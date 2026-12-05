package transport

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/JustKiet/kai-desktop/services/svc-chat/internal/app"
	"github.com/redis/go-redis/v9"
)

type Streams struct {
	Client        *redis.Client
	Reader        *redis.Client
	Prefix        string
	CancelChannel string
	FailureTTL    time.Duration
}

func (s *Streams) LegacyOwner(ctx context.Context, run string) (string, error) {
	owner, err := s.Client.Get(ctx, s.Prefix+run+":owner").Result()
	if errors.Is(err, redis.Nil) {
		return "", nil
	}
	return owner, err
}

func (s *Streams) Read(ctx context.Context, run, cursor string, block time.Duration, count int64) ([]app.Event, error) {
	if deadline, ok := ctx.Deadline(); ok {
		block = min(time.Until(deadline), block)
	}
	if block < time.Millisecond {
		block = -1 // Omit BLOCK, since zero would block indefinitely.
	}
	streams, err := s.Reader.XRead(ctx, &redis.XReadArgs{
		Streams: []string{s.Prefix + run, cursor}, Count: count, Block: block,
	}).Result()
	if errors.Is(err, redis.Nil) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var entries []app.Event
	for _, stream := range streams {
		for _, message := range stream.Messages {
			data, _ := message.Values["data"].(string)
			entries = append(entries, app.Event{ID: message.ID, Data: data})
		}
	}
	return entries, nil
}

func (s *Streams) Cancel(ctx context.Context, run string) error {
	raw, err := json.Marshal(map[string]string{"run_id": run})
	if err != nil {
		return err
	}
	return s.Client.Publish(ctx, s.CancelChannel, raw).Err()
}

func (s *Streams) RecordFailure(ctx context.Context, run, event string) error {
	key := s.Prefix + run
	_, err := s.Client.TxPipelined(ctx, func(pipe redis.Pipeliner) error {
		pipe.XAdd(ctx, &redis.XAddArgs{Stream: key, Values: map[string]string{"data": event}})
		pipe.Expire(ctx, key, s.FailureTTL)
		return nil
	})
	return err
}
