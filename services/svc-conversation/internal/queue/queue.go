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
)

type Broker struct {
	Client          platformqueue.Broker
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
	return b.Client.ConsumeOrdered(ctx, b.CheckpointQueue, b.DeadStream, func(delivery platformqueue.Delivery) error {
		return b.handle(ctx, store, delivery)
	})
}

func (b *Broker) handle(ctx context.Context, store *data.Store, delivery platformqueue.Delivery) error {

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
	// transient database failures. Interrupted work is redelivered.
	delay := time.Second
	for {
		attempt, cancel := context.WithTimeout(ctx, 15*time.Second)
		err := store.HandleCheckpoint(attempt, checkpoint)
		cancel()
		switch {
		case err == nil, errors.Is(err, data.ErrNotFound):
			ack, cancel := context.WithTimeout(ctx, 5*time.Second)
			defer cancel()
			return delivery.Ack(ack)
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

func (b *Broker) reject(ctx context.Context, delivery platformqueue.Delivery, reason string) error {
	attempt, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return delivery.Reject(attempt, reason)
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
