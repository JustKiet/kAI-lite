package platformqueue

import (
	"context"
	"errors"
	"net"
	"net/url"
	"sync"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"
)

var errUnroutable = errors.New("RabbitMQ returned an unroutable message")

type rabbit struct {
	address string
	mu      sync.Mutex
	conn    *amqp.Connection
	closed  bool
}

func newRabbit(address string) (*rabbit, error) {
	u, err := url.Parse(address)
	if err != nil || u.Hostname() == "" {
		return nil, errors.New("RABBITMQ_URL requires an AMQP server URL")
	}
	if _, err := amqp.ParseURI(address); err != nil {
		return nil, errors.New("invalid RABBITMQ_URL")
	}
	return &rabbit{address: address}, nil
}

// Reuse the connection, isolating confirmations and protocol errors per channel.
func (r *rabbit) channel(ctx context.Context) (*amqp.Channel, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if r.closed {
		return nil, amqp.ErrClosed
	}
	if r.conn == nil || r.conn.IsClosed() {
		conn, err := amqp.DialConfig(r.address, amqp.Config{Dial: func(network, address string) (net.Conn, error) {
			d := net.Dialer{Timeout: 3 * time.Second}
			socket, err := d.DialContext(ctx, network, address)
			if err != nil {
				return nil, err
			}
			// The client clears the handshake deadline once connected.
			if err := socket.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
				socket.Close()
				return nil, err
			}
			return socket, nil
		}})
		if err != nil {
			return nil, err
		}
		r.conn = conn
	}
	return r.conn.Channel()
}

func (r *rabbit) Close() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = true
	if r.conn != nil {
		_ = r.conn.Close()
	}
}

func declare(ch *amqp.Channel, queue string) error {
	_, err := ch.QueueDeclare(queue, true, false, false, false, nil)
	return err
}

func (r *rabbit) VerifyQueue(ctx context.Context, queue string) error {
	ch, err := r.channel(ctx)
	if err != nil {
		return err
	}
	defer ch.Close()
	return declare(ch, queue)
}

func (r *rabbit) Publish(ctx context.Context, queue, id string, body []byte) error {
	return r.send(ctx, queue, id, body, nil)
}

func (r *rabbit) send(ctx context.Context, queue, id string, body []byte, headers amqp.Table) error {
	ch, err := r.channel(ctx)
	if err != nil {
		return err
	}
	defer ch.Close()
	if err := declare(ch, queue); err != nil {
		return err
	}
	if err := ch.Confirm(false); err != nil {
		return err
	}
	returns := ch.NotifyReturn(make(chan amqp.Return, 1))
	if err := ctx.Err(); err != nil {
		return err
	}
	confirmation, err := ch.PublishWithDeferredConfirmWithContext(ctx, "", queue, true, false, amqp.Publishing{
		DeliveryMode: amqp.Persistent, ContentType: "application/json", MessageId: id, Body: body, Headers: headers,
	})
	if err != nil {
		return err
	}
	ok, err := confirmation.WaitContext(ctx)
	if err != nil {
		return err
	}
	return checkConfirmation(ok, returns)
}

func checkConfirmation(ok bool, returns <-chan amqp.Return) error {
	// A mandatory return precedes its confirm, even when the confirm is positive.
	select {
	case _, returned := <-returns:
		if returned {
			return errUnroutable
		}
	default:
	}
	// A closed channel can also resolve a pending confirmation as false.
	if !ok {
		return errors.New("RabbitMQ publish was not confirmed")
	}
	return nil
}

type rabbitDelivery struct {
	msg         amqp.Delivery
	queue, dead string
	send        func(context.Context, string, string, []byte, amqp.Table) error
}

func (d rabbitDelivery) Data() []byte { return d.msg.Body }
func (d rabbitDelivery) Ack(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return d.msg.Ack(false)
}
func (d rabbitDelivery) Reject(ctx context.Context, reason string) error {
	headers := amqp.Table{"Kai-Source-Stream": d.queue, "Kai-Failure-Reason": reason}
	if err := d.send(ctx, d.dead, d.msg.MessageId, d.msg.Body, headers); err != nil {
		return err
	}
	return d.Ack(ctx)
}

func (r *rabbit) ConsumeOrdered(ctx context.Context, queue, dead string, handle func(Delivery) error) error {
	ch, err := r.channel(ctx)
	if err != nil {
		return err
	}
	defer ch.Close() // Requeue any unsettled delivery on handler failure.
	for _, name := range []string{queue, dead} {
		if err := declare(ch, name); err != nil {
			return err
		}
	}
	if err := ch.Qos(1, 0, false); err != nil {
		return err
	}
	// Exclusive consumption prevents two replicas from interleaving checkpoints.
	messages, err := ch.ConsumeWithContext(ctx, queue, "", false, true, false, false, nil)
	if err != nil {
		return err
	}
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case msg, ok := <-messages:
			if !ok {
				return amqp.ErrClosed
			}
			if err := handle(rabbitDelivery{msg, queue, dead, r.send}); err != nil {
				return err
			}
		}
	}
}
