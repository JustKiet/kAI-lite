package queue

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/JustKiet/kai-desktop/libs/platform-queue"
	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/data"
	"github.com/nats-io/nats.go/jetstream"
)

type Broker struct {
	Client          *platformqueue.Client
	CheckpointQueue string
	SandboxQueue    string
	DeadStream      string
	Logger          *slog.Logger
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
	startup, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	consumer, err := b.Client.JS.Consumer(startup, b.CheckpointQueue, platformqueue.ConsumerName)
	if err != nil {
		return err
	}
	config := consumer.CachedInfo().Config
	if config.AckPolicy != jetstream.AckExplicitPolicy || config.MaxAckPending != 1 ||
		config.FilterSubject != platformqueue.Subject(b.CheckpointQueue) ||
		config.AckWait != platformqueue.AckWait || config.MaxDeliver != -1 {
		return errors.New("checkpoint consumer must use the provisioned ordered work queue settings")
	}
	messages, err := consumer.Messages(jetstream.PullMaxMessages(1))
	if err != nil {
		return err
	}
	defer messages.Stop()
	b.Logger.Info("consuming Conversation checkpoints", "queue", b.CheckpointQueue)
	for {
		delivery, err := messages.Next(jetstream.NextContext(ctx))
		if err != nil {
			return err
		}
		if err := b.handle(ctx, store, delivery); err != nil {
			return err
		}
	}
}

func (b *Broker) handle(ctx context.Context, store *data.Store, delivery jetstream.Msg) error {
	stopHeartbeat := platformqueue.KeepAlive(ctx, delivery)
	defer stopHeartbeat()
	checkpoint, err := data.ParseCheckpoint(delivery.Data())
	if err != nil {
		var reference struct {
			RunID string `json:"run_id"`
		}
		if json.Unmarshal(delivery.Data(), &reference) == nil && reference.RunID != "" {
			attempt, cancel := context.WithTimeout(ctx, 5*time.Second)
			settleErr := store.FailUnreadableCheckpoint(attempt, reference.RunID)
			cancel()
			if settleErr != nil {
				b.Logger.Warn("could not settle unreadable checkpoint", "run_id", reference.RunID, "error", settleErr)
			}
		}
		b.Logger.Warn("rejecting unreadable checkpoint", "run_id", reference.RunID)
		return b.reject(ctx, delivery, "unreadable_checkpoint")
	}
	// Retry the current delivery in place to preserve checkpoint order across
	// transient database failures. The ack deadline recovers interrupted work.
	delay := time.Second
	for {
		attempt, cancel := context.WithTimeout(ctx, 15*time.Second)
		err := store.HandleCheckpoint(attempt, checkpoint)
		cancel()
		switch {
		case err == nil, errors.Is(err, data.ErrNotFound):
			ack, cancel := context.WithTimeout(ctx, 5*time.Second)
			defer cancel()
			return delivery.DoubleAck(ack)
		case errors.Is(err, data.ErrForbidden), errors.Is(err, data.ErrInvalidCheckpoint):
			b.Logger.Warn("rejecting inconsistent checkpoint", "run_id", checkpoint.RunID, "seq", checkpoint.Seq)
			return b.reject(ctx, delivery, "inconsistent_checkpoint")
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

func (b *Broker) reject(ctx context.Context, delivery jetstream.Msg, reason string) error {
	attempt, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return b.Client.DeadLetter(attempt, b.DeadStream, b.CheckpointQueue, delivery, reason)
}

func (b *Broker) DeleteSandbox(ctx context.Context, conversationID, sandboxID, userID string) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	body, err := json.Marshal(map[string]string{
		"conversation_id": conversationID, "sandbox_id": sandboxID, "user_id": userID,
	})
	if err != nil {
		return err
	}
	id := fmt.Sprintf("%s:%s", conversationID, sandboxID)
	return b.Client.Publish(ctx, b.SandboxQueue, id, body)
}
