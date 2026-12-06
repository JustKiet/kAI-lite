package platformqueue

import (
	"context"
	"fmt"
	"time"

	"github.com/nats-io/nats.go/jetstream"
)

type WorkQueue struct {
	Name          string
	MaxAckPending int
}

type Topology struct {
	Queues       []WorkQueue
	DeadStream   string
	QueueBytes   int64
	DeadBytes    int64
	DeadSubjects []string
	Replicas     int
}

func Provision(ctx context.Context, js jetstream.JetStream, config Topology) error {
	names := []string{config.DeadStream}
	for _, queue := range config.Queues {
		names = append(names, queue.Name)
	}
	if err := ValidateNames(names...); err != nil {
		return err
	}
	if _, err := js.CreateOrUpdateStream(ctx, jetstream.StreamConfig{
		Name: config.DeadStream, Subjects: config.DeadSubjects, Storage: jetstream.FileStorage,
		Retention: jetstream.LimitsPolicy, Discard: jetstream.DiscardNew, MaxBytes: config.DeadBytes,
		MaxAge: 14 * 24 * time.Hour, Replicas: config.Replicas,
	}); err != nil {
		return fmt.Errorf("provision dead-letter stream: %w", err)
	}
	for _, queue := range config.Queues {
		stream, err := js.CreateOrUpdateStream(ctx, jetstream.StreamConfig{
			Name: queue.Name, Subjects: []string{Subject(queue.Name)}, Storage: jetstream.FileStorage,
			Retention: jetstream.WorkQueuePolicy, Discard: jetstream.DiscardNew, MaxBytes: config.QueueBytes,
			Replicas: config.Replicas,
		})
		if err != nil {
			return fmt.Errorf("provision stream %s: %w", queue.Name, err)
		}
		if _, err := stream.CreateOrUpdateConsumer(ctx, jetstream.ConsumerConfig{
			Durable: ConsumerName, AckPolicy: jetstream.AckExplicitPolicy, FilterSubject: Subject(queue.Name),
			AckWait: AckWait, MaxAckPending: queue.MaxAckPending, MaxDeliver: -1,
		}); err != nil {
			return fmt.Errorf("provision consumer for %s: %w", queue.Name, err)
		}
	}
	return nil
}
