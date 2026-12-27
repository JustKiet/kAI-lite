package main

import (
	"context"
	"fmt"
	"log"
	"os"
	"strconv"
	"time"

	"github.com/JustKiet/kai-desktop/libs/platform-queue"
)

func env(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func positive(name, fallback string) int {
	value, err := strconv.Atoi(env(name, fallback))
	if err != nil || value < 1 {
		log.Fatalf("%s must be a positive integer", name)
	}
	return value
}

func run() error {
	client, err := platformqueue.Open(os.Getenv("NATS_URL"), os.Getenv("NATS_USER"), os.Getenv("NATS_PASSWORD"), "init")
	if err != nil {
		return err
	}
	defer client.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	config := platformqueue.Topology{
		Queues: []platformqueue.WorkQueue{
			{Name: env("LLM_QUEUE", "llm_queue"), MaxAckPending: positive("WORKER_CONCURRENCY", "8")},
			{Name: env("CHECKPOINT_QUEUE", "checkpoint_queue"), MaxAckPending: 1},
			{Name: env("INGESTION_QUEUE", "ingestion_queue"), MaxAckPending: positive("INGESTION_PREFETCH", "2")},
			{Name: env("SANDBOX_CLEANUP_QUEUE", "sandbox_cleanup_queue"), MaxAckPending: 1},
		},
		DeadStream: platformqueue.DeadStream, DeadSubjects: []string{"kai.dead.*"},
		QueueBytes: int64(positive("NATS_QUEUE_MAX_BYTES", "67108864")),
		DeadBytes:  int64(positive("NATS_DEAD_MAX_BYTES", "67108864")),
		Replicas:   positive("NATS_REPLICAS", "1"),
	}
	if err := platformqueue.Provision(ctx, client.JS, config); err != nil {
		return err
	}
	fmt.Printf("JetStream ready with %d work queues and a dead-letter stream\n", len(config.Queues))
	return nil
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
