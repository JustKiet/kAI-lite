// Package platformqueue defines the shared Worker queue topology.
package platformqueue

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"
)

const deadLetterExchange = "llm_dlx"

func Dial(ctx context.Context, url string) (*amqp.Connection, error) {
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

func Declare(conn *amqp.Connection, queue string, logger *slog.Logger) (*amqp.Channel, error) {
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
	logger.Warn("using existing RabbitMQ queue with different declaration", "queue", queue)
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
