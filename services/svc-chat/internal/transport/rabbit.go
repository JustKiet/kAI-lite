package transport

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/JustKiet/kai-desktop/libs/platform-queue"
	"github.com/JustKiet/kai-desktop/services/svc-chat/internal/app"
	amqp "github.com/rabbitmq/amqp091-go"
)

type Broker struct {
	URL             string
	WorkerQueue     string
	CheckpointQueue string
	Logger          *slog.Logger

	mu     sync.Mutex
	idle   []*dispatch
	closed bool
}

type dispatch struct {
	*Broker
	connection *amqp.Connection
	channel    *amqp.Channel
	returns    <-chan amqp.Return
	confirms   <-chan amqp.Confirmation
	discard    bool
}

func (b *Broker) Prepare(parent context.Context) (app.Dispatch, error) {
	b.mu.Lock()
	for len(b.idle) > 0 {
		last := len(b.idle) - 1
		sender := b.idle[last]
		b.idle[last] = nil
		b.idle = b.idle[:last]
		if !sender.connection.IsClosed() && !sender.channel.IsClosed() {
			b.mu.Unlock()
			return sender, nil
		}
		_ = sender.connection.CloseDeadline(time.Now())
	}
	closed := b.closed
	b.mu.Unlock()
	if closed {
		return nil, errors.New("broker is closed")
	}
	ctx, cancel := context.WithTimeout(parent, 5*time.Second)
	defer cancel()
	conn, err := platformqueue.Dial(ctx, b.URL)
	if err != nil {
		return nil, err
	}
	stop := context.AfterFunc(ctx, func() { _ = conn.CloseDeadline(time.Now()) })
	defer stop()
	sender := &dispatch{Broker: b, connection: conn}
	checkpoints, err := platformqueue.Declare(conn, b.CheckpointQueue, b.Logger)
	if err == nil {
		err = checkpoints.Close()
	}
	if err == nil {
		sender.channel, err = platformqueue.Declare(conn, b.WorkerQueue, b.Logger)
	}
	if err == nil {
		err = sender.channel.Confirm(false)
	}
	if err != nil {
		_ = sender.connection.CloseDeadline(time.Now())
		return nil, err
	}
	sender.returns = sender.channel.NotifyReturn(make(chan amqp.Return, 1))
	sender.confirms = sender.channel.NotifyPublish(make(chan amqp.Confirmation, 1))
	if err := ctx.Err(); err != nil {
		_ = sender.connection.CloseDeadline(time.Now())
		return nil, err
	}
	return sender, nil
}

func (b *Broker) Close() {
	b.mu.Lock()
	b.closed = true
	idle := b.idle
	b.idle = nil
	b.mu.Unlock()
	for _, sender := range idle {
		_ = sender.connection.CloseDeadline(time.Now())
	}
}

func (d *dispatch) Close() {
	d.mu.Lock()
	if !d.discard && !d.closed && len(d.idle) < 4 && !d.channel.IsClosed() && !d.connection.IsClosed() {
		d.idle = append(d.idle, d)
		d.mu.Unlock()
		return
	}
	d.mu.Unlock()
	_ = d.connection.CloseDeadline(time.Now().Add(time.Second))
}

func (d *dispatch) Publish(ctx context.Context, body []byte) error {
	return d.publish(ctx, d.WorkerQueue, body)
}

func (d *dispatch) PublishCheckpoint(ctx context.Context, body []byte) error {
	return d.publish(ctx, d.CheckpointQueue, body)
}

// One publish is in flight on this channel at a time. RabbitMQ sends the
// return for an unroutable mandatory publish before its confirmation.
func (d *dispatch) publish(parent context.Context, queue string, body []byte) (err error) {
	defer func() {
		d.discard = d.discard || err != nil
	}()
	ctx, cancel := context.WithTimeout(parent, 5*time.Second)
	defer cancel()
	if err := ctx.Err(); err != nil {
		return err
	}
	stop := context.AfterFunc(ctx, func() { _ = d.connection.CloseDeadline(time.Now()) })
	defer stop()
	err = d.channel.PublishWithContext(ctx, "", queue, true, false, amqp.Publishing{
		ContentType: "application/json", DeliveryMode: amqp.Persistent, Body: body,
	})
	if err != nil {
		return err
	}
	select {
	case confirm, ok := <-d.confirms:
		if !ok {
			return errors.New("broker disconnected before confirming the publish")
		}
		select {
		case _, returned := <-d.returns:
			if returned {
				return app.ErrRejected
			}
		default:
		}
		if !confirm.Ack {
			return errors.New("broker did not acknowledge the publish")
		}
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
