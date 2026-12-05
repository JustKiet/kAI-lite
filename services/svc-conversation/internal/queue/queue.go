package queue

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"time"

	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/data"
	amqp "github.com/rabbitmq/amqp091-go"
)

const deadLetterExchange = "llm_dlx"

type Broker struct {
	URL             string
	CheckpointQueue string
	SandboxQueue    string
	Prefetch        int
	Logger          *slog.Logger
}

func (b *Broker) Validate() error {
	if _, err := amqp.ParseURI(b.URL); err != nil {
		return errors.New("invalid Conversation AMQP URL")
	}
	return nil
}

func dial(ctx context.Context, url string) (*amqp.Connection, error) {
	return amqp.DialConfig(url, amqp.Config{Dial: func(network, address string) (net.Conn, error) {
		dialer := net.Dialer{Timeout: 5 * time.Second}
		conn, err := dialer.DialContext(ctx, network, address)
		if err != nil {
			return nil, err
		}
		deadline := time.Now().Add(5 * time.Second)
		if ctxDeadline, ok := ctx.Deadline(); ok && ctxDeadline.Before(deadline) {
			deadline = ctxDeadline
		}
		if err := conn.SetDeadline(deadline); err != nil {
			_ = conn.Close()
			return nil, err
		}
		return conn, nil
	}})
}

func (b *Broker) declare(conn *amqp.Connection, queue string) (*amqp.Channel, error) {
	ch, err := conn.Channel()
	if err != nil {
		return nil, err
	}
	if err := declareTopology(ch, queue); err == nil {
		return ch, nil
	} else {
		_ = ch.Close()
		var failure *amqp.Error
		if !errors.As(err, &failure) || failure.Code != amqp.PreconditionFailed {
			return nil, err
		}
	}
	// Existing Python deployments can carry a queue declared before the DLX
	// was introduced. The queue is usable with its existing arguments.
	b.Logger.Warn("using existing RabbitMQ queue with different declaration", "queue", queue)
	ch, err = conn.Channel()
	if err != nil {
		return nil, err
	}
	if _, err := ch.QueueInspect(queue); err != nil {
		_ = ch.Close()
		return nil, err
	}
	return ch, nil
}

func declareTopology(ch *amqp.Channel, queue string) error {
	dead := queue + ".dead"
	if err := ch.ExchangeDeclare(deadLetterExchange, "direct", true, false, false, false, nil); err != nil {
		return err
	}
	if _, err := ch.QueueDeclare(dead, true, false, false, false, amqp.Table{"x-queue-type": "quorum"}); err != nil {
		return err
	}
	if err := ch.QueueBind(dead, dead, deadLetterExchange, false, nil); err != nil {
		return err
	}
	_, err := ch.QueueDeclare(queue, true, false, false, false, amqp.Table{
		"x-queue-type": "quorum", "x-dead-letter-exchange": deadLetterExchange, "x-dead-letter-routing-key": dead,
	})
	return err
}

func (b *Broker) Run(ctx context.Context, store *data.Store) {
	delay := time.Second
	for ctx.Err() == nil {
		started := time.Now()
		err := b.consume(ctx, store)
		if ctx.Err() != nil {
			return
		}
		if time.Since(started) >= time.Minute {
			delay = time.Second
		}
		b.Logger.Warn("checkpoint consumer disconnected", "error", err, "retry_in", delay)
		if !wait(ctx, delay) {
			return
		}
		delay = min(delay*2, 15*time.Second)
	}
}

func (b *Broker) consume(ctx context.Context, store *data.Store) error {
	conn, err := dial(ctx, b.URL)
	if err != nil {
		return err
	}
	defer func() { _ = conn.CloseDeadline(time.Now().Add(2 * time.Second)) }()
	ch, err := b.declare(conn, b.CheckpointQueue)
	if err != nil {
		return err
	}
	if err := ch.Qos(b.Prefetch, 0, false); err != nil {
		return err
	}
	deliveries, err := ch.ConsumeWithContext(ctx, b.CheckpointQueue, "", false, false, false, false, nil)
	if err != nil {
		return err
	}
	closed := ch.NotifyClose(make(chan *amqp.Error, 1))
	b.Logger.Info("consuming Conversation checkpoints", "queue", b.CheckpointQueue)
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case failure := <-closed:
			if failure != nil {
				return failure
			}
			return errors.New("checkpoint channel closed")
		case delivery, ok := <-deliveries:
			if !ok {
				return errors.New("checkpoint deliveries closed")
			}
			if err := b.handle(ctx, store, delivery); err != nil {
				return err
			}
		}
	}
}

func (b *Broker) handle(ctx context.Context, store *data.Store, delivery amqp.Delivery) error {
	checkpoint, err := data.ParseCheckpoint(delivery.Body)
	if err != nil {
		var reference struct {
			RunID string `json:"run_id"`
		}
		if json.Unmarshal(delivery.Body, &reference) == nil && reference.RunID != "" {
			attempt, cancel := context.WithTimeout(ctx, 5*time.Second)
			settleErr := store.FailUnreadableCheckpoint(attempt, reference.RunID)
			cancel()
			if settleErr != nil {
				b.Logger.Warn("could not settle unreadable checkpoint", "run_id", reference.RunID, "error", settleErr)
			}
		}
		b.Logger.Warn("rejecting unreadable checkpoint", "run_id", reference.RunID)
		return delivery.Nack(false, false)
	}
	// Retry the current delivery in place to preserve checkpoint order across
	// transient database failures. Closing the channel requeues unacked work.
	delay := time.Second
	for {
		attempt, cancel := context.WithTimeout(ctx, 15*time.Second)
		err := store.HandleCheckpoint(attempt, checkpoint)
		cancel()
		switch {
		case err == nil, errors.Is(err, data.ErrNotFound):
			return delivery.Ack(false)
		case errors.Is(err, data.ErrForbidden), errors.Is(err, data.ErrInvalidCheckpoint):
			b.Logger.Warn("rejecting inconsistent checkpoint", "run_id", checkpoint.RunID, "seq", checkpoint.Seq)
			return delivery.Nack(false, false)
		default:
			b.Logger.Warn("checkpoint persistence failed, retrying", "run_id", checkpoint.RunID, "seq", checkpoint.Seq, "error", err)
			if !wait(ctx, delay) {
				return ctx.Err()
			}
			delay = min(delay*2, 15*time.Second)
		}
	}
}

func wait(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func (b *Broker) DeleteSandbox(ctx context.Context, conversationID, sandboxID, userID string) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	conn, err := dial(ctx, b.URL)
	if err != nil {
		return err
	}
	defer func() { _ = conn.CloseDeadline(time.Now().Add(time.Second)) }()
	ch, err := b.declare(conn, b.SandboxQueue)
	if err != nil {
		return err
	}
	if err := ch.Confirm(false); err != nil {
		return err
	}
	body, err := json.Marshal(map[string]string{
		"conversation_id": conversationID, "sandbox_id": sandboxID, "user_id": userID,
	})
	if err != nil {
		return err
	}
	confirmation, err := ch.PublishWithDeferredConfirmWithContext(ctx, "", b.SandboxQueue, false, false, amqp.Publishing{
		ContentType: "application/json", DeliveryMode: amqp.Persistent, Body: body,
	})
	if err != nil {
		return err
	}
	accepted, err := confirmation.WaitContext(ctx)
	if err == nil && !accepted {
		return fmt.Errorf("RabbitMQ rejected sandbox cleanup")
	}
	return err
}
