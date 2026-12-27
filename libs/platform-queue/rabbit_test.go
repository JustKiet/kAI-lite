package platformqueue

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	amqp "github.com/rabbitmq/amqp091-go"
)

func TestProvider(t *testing.T) {
	t.Setenv("NATS_URL", "https://invalid")
	t.Setenv("RABBITMQ_URL", "amqp://fixture:secret@localhost/test")
	for _, p := range []string{"", "nats", "invalid", " RabbitMQ "} {
		t.Setenv("QUEUE_PROVIDER", p)
		b, err := OpenFromEnv("chat")
		switch p {
		case "", "nats":
			if err == nil || !strings.Contains(err.Error(), "NATS_URL") {
				t.Fatalf("default provider: %v", err)
			}
		case "invalid":
			if err == nil {
				t.Fatal("accepted unknown provider")
			}
		default:
			if err != nil {
				t.Fatal(err)
			}
			b.Close()
		}
	}
	for _, u := range []string{"", "http://fixture:secret@localhost", "amqp://user:secret@%zz"} {
		t.Setenv("RABBITMQ_URL", u)
		if _, err := OpenFromEnv("conversation"); err == nil || strings.Contains(err.Error(), "secret") {
			t.Fatalf("bad URL error: %v", err)
		}
	}
}

func TestMandatoryReturns(t *testing.T) {
	returns := make(chan amqp.Return, 1)
	if err := checkConfirmation(true, returns); err != nil {
		t.Fatal(err)
	}
	returns <- amqp.Return{}
	if !RejectsPublish(checkConfirmation(true, returns)) {
		t.Fatal("unroutable publish accepted")
	}
	close(returns)
	if err := checkConfirmation(false, returns); err == nil || RejectsPublish(err) {
		t.Fatal("lost confirmation must remain ambiguous")
	}
}

type ackRecorder struct {
	amqp.Acknowledger
	count int
}

func (a *ackRecorder) Ack(tag uint64, multiple bool) error {
	if tag != 7 || multiple {
		return errors.New("unexpected delivery")
	}
	a.count++
	return nil
}

func TestDeadLetterBeforeAck(t *testing.T) {
	a := &ackRecorder{}
	failure := errors.New("unconfirmed")
	d := rabbitDelivery{queue: "checkpoints", dead: DeadStream, msg: amqp.Delivery{Acknowledger: a, DeliveryTag: 7, MessageId: "run:1", Body: []byte("broken")}}
	d.send = func(_ context.Context, q, id string, body []byte, h amqp.Table) error {
		if a.count != 0 || q != "kai_dead" || id != "run:1" || string(body) != "broken" || h["Kai-Source-Stream"] != "checkpoints" || h["Kai-Failure-Reason"] != "invalid" {
			t.Fatal("wrong dead letter or premature ACK")
		}
		return failure
	}
	if err := d.Reject(t.Context(), "invalid"); err != failure || a.count != 0 {
		t.Fatal("ACK on failed handoff")
	}
	failure = nil
	if err := d.Reject(t.Context(), "invalid"); err != nil || a.count != 1 {
		t.Fatal("missing ACK")
	}
}

// Use only with a disposable broker. The fixture owns the vhost.
func TestRabbitRedelivery(t *testing.T) {
	address := os.Getenv("KAI_DISPOSABLE_RABBITMQ_URL")
	if address == "" {
		t.Skip("requires disposable RabbitMQ")
	}
	r, err := newRabbit(address)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	q := "test_" + uuid.NewString()
	dead := q + "_dead"
	if err := r.Publish(ctx, q, "run:1", []byte("broken")); err != nil {
		t.Fatal(err)
	}
	stop := errors.New("stop")
	for i := 0; i < 2; i++ {
		err = r.ConsumeOrdered(ctx, q, dead, func(d Delivery) error {
			if string(d.Data()) != "broken" || d.(rabbitDelivery).msg.Redelivered != (i == 1) {
				return errors.New("invalid redelivery")
			}
			if i == 1 {
				if err := d.Reject(ctx, "invalid"); err != nil {
					return err
				}
			}
			return stop
		})
		if err != stop {
			t.Fatal(err)
		}
	}
	ch, err := r.channel(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer ch.Close()
	m, ok, err := ch.Get(dead, true)
	if err != nil || !ok || m.MessageId != "run:1" || m.ContentType != "application/json" || m.DeliveryMode != amqp.Persistent || string(m.Body) != "broken" {
		t.Fatalf("dead letter: %+v %v", m, err)
	}
	if _, ok, err := ch.Get(q, true); err != nil || ok {
		t.Fatal("original not settled", err)
	}
	if err := r.conn.Close(); err != nil {
		t.Fatal(err)
	}
	if err := r.VerifyQueue(ctx, q); err != nil {
		t.Fatal("reconnect", err)
	}
}

// Set KAI_QUEUE_PYTHON to an interpreter with the worker dependencies installed.
func TestRabbitPythonInterop(t *testing.T) {
	address, python := os.Getenv("KAI_DISPOSABLE_RABBITMQ_URL"), os.Getenv("KAI_QUEUE_PYTHON")
	if address == "" || python == "" {
		t.Skip("requires disposable RabbitMQ and worker Python")
	}
	r, err := newRabbit(address)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	q := "interop_" + uuid.NewString()
	body := []byte(`{"run":"one"}`)
	if err := r.Publish(ctx, q, "run:1", body); err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(ctx, python, "-B", "-c", `
import asyncio, os, sys
sys.path.insert(0, "python/src")
from kai_queue.rabbitmq import RabbitBroker, RabbitDelivery, DEAD_QUEUE

async def check(q):
    broker = RabbitBroker(os.environ["KAI_DISPOSABLE_RABBITMQ_URL"])
    try:
        channel = await (await broker._connect()).channel()
        work = await channel.declare_queue(q, durable=True)
        msg = await work.get()
        assert msg.message_id == "run:1" and msg.delivery_mode == 2
        assert msg.content_type == "application/json" and msg.body == b'{"run":"one"}'
        await RabbitDelivery(broker, q, msg).reject("invalid")
        dead = await channel.declare_queue(DEAD_QUEUE, durable=True)
        rejected = await dead.get()
        assert rejected.headers["Kai-Source-Stream"] == q
        assert rejected.headers["Kai-Failure-Reason"] == "invalid"
        await broker.publish(q, rejected.body, rejected.message_id)
        await rejected.ack()
    finally:
        await broker.close()

asyncio.run(check(sys.argv[1]))
`, q)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("Python adapter: %v %s", err, out)
	}
	done := errors.New("consumed")
	err = r.ConsumeOrdered(ctx, q, DeadStream, func(d Delivery) error {
		msg := d.(rabbitDelivery).msg
		if string(msg.Body) != string(body) || msg.MessageId != "run:1" || msg.DeliveryMode != amqp.Persistent || msg.ContentType != "application/json" {
			return errors.New("Python message did not preserve the wire contract")
		}
		if err := d.Ack(ctx); err != nil {
			return err
		}
		return done
	})
	if err != done {
		t.Fatal(err)
	}
}
