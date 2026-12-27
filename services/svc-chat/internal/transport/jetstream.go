package transport

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/JustKiet/kai-desktop/libs/platform-queue"
	"github.com/JustKiet/kai-desktop/services/svc-chat/internal/app"
)

type Broker struct {
	Client          platformqueue.Publisher
	WorkerQueue     string
	CheckpointQueue string
}

type dispatch struct {
	*Broker
}

func (b *Broker) Prepare(parent context.Context) (app.Dispatch, error) {
	ctx, cancel := context.WithTimeout(parent, 5*time.Second)
	defer cancel()
	for _, queue := range []string{b.WorkerQueue, b.CheckpointQueue} {
		if err := b.Client.VerifyQueue(ctx, queue); err != nil {
			return nil, err
		}
	}
	return &dispatch{b}, nil
}

func (d *dispatch) Close() {}

func (d *dispatch) Publish(ctx context.Context, body []byte) error {
	return d.publish(ctx, d.WorkerQueue, body, false)
}

func (d *dispatch) PublishCheckpoint(ctx context.Context, body []byte) error {
	return d.publish(ctx, d.CheckpointQueue, body, true)
}

func (d *dispatch) publish(parent context.Context, queue string, body []byte, checkpoint bool) error {
	var reference struct {
		RunID string `json:"run_id"`
		Seq   int    `json:"seq"`
	}
	if err := json.Unmarshal(body, &reference); err != nil || reference.RunID == "" {
		return errors.New("broker payload requires a run ID")
	}
	id := reference.RunID
	if checkpoint {
		id = fmt.Sprintf("%s:%d", id, reference.Seq)
	}
	ctx, cancel := context.WithTimeout(parent, 5*time.Second)
	defer cancel()
	err := d.Client.Publish(ctx, queue, id, body)
	if platformqueue.RejectsPublish(err) {
		return fmt.Errorf("%w: %w", app.ErrRejected, err)
	}
	return err
}
