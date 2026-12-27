package platformqueue

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
)

const (
	ConsumerName = "work"
	DeadStream   = "kai_dead"
	AckWait      = 60 * time.Second
	AckInterval  = 15 * time.Second
)

var queueName = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)

type Client struct {
	conn *nats.Conn
	JS   jetstream.JetStream
}

type Publisher interface {
	VerifyQueue(context.Context, string) error
	Publish(context.Context, string, string, []byte) error
}

type Delivery interface {
	Data() []byte
	Ack(context.Context) error
	Reject(context.Context, string) error
}

type Broker interface {
	Publisher
	ConsumeOrdered(ctx context.Context, queue, dead string, handle func(Delivery) error) error
	Close()
}

func OpenFromEnv(role string) (Broker, error) {
	switch strings.ToLower(strings.TrimSpace(os.Getenv("QUEUE_PROVIDER"))) {
	case "", "nats":
		return Open(os.Getenv("NATS_URL"), os.Getenv("NATS_USER"), os.Getenv("NATS_PASSWORD"), role, nats.RetryOnFailedConnect(true))
	case "rabbitmq":
		return newRabbit(os.Getenv("RABBITMQ_URL"))
	default:
		return nil, errors.New("QUEUE_PROVIDER must be nats or rabbitmq")
	}
}

func Open(address, user, password, role string, options ...nats.Option) (*Client, error) {
	if address == "" {
		address = "nats://localhost:4222"
	}
	for endpoint := range strings.SplitSeq(address, ",") {
		parsed, err := url.Parse(strings.TrimSpace(endpoint))
		if err != nil || (parsed.Scheme != "nats" && parsed.Scheme != "tls") || parsed.Hostname() == "" {
			return nil, errors.New("NATS_URL must contain NATS or TLS server URLs")
		}
	}
	opts := []nats.Option{
		nats.Name("kai-" + role), nats.CustomInboxPrefix("_INBOX.kai." + role),
		nats.Timeout(3 * time.Second), nats.ReconnectWait(time.Second),
		nats.MaxReconnects(-1), nats.ReconnectBufSize(-1),
	}
	if user != "" {
		opts = append(opts, nats.UserInfo(user, password))
	}
	conn, err := nats.Connect(address, append(opts, options...)...)
	if err != nil {
		return nil, fmt.Errorf("connect to NATS: %w", err)
	}
	js, err := jetstream.New(conn)
	if err != nil {
		conn.Close()
		return nil, err
	}
	return &Client{conn: conn, JS: js}, nil
}

func (c *Client) Close() {
	c.conn.Close()
}

func Subject(queue string) string {
	return "kai.work." + queue
}

func DeadSubject(queue string) string {
	return "kai.dead." + queue
}

func ValidateNames(names ...string) error {
	used := make(map[string]bool)
	for _, name := range names {
		if !queueName.MatchString(name) || used[name] {
			return fmt.Errorf("queue names must be distinct and use letters, digits, underscores or hyphens: %q", name)
		}
		used[name] = true
	}
	return nil
}

func (c *Client) VerifyQueue(ctx context.Context, queue string) error {
	stream, err := c.JS.Stream(ctx, queue)
	if err != nil {
		return err
	}
	config := stream.CachedInfo().Config
	if config.Storage != jetstream.FileStorage || config.Retention != jetstream.WorkQueuePolicy ||
		config.Discard != jetstream.DiscardNew || len(config.Subjects) != 1 || config.Subjects[0] != Subject(queue) {
		return fmt.Errorf("JetStream stream %q must be a file-backed work queue for %s with DiscardNew", queue, Subject(queue))
	}
	return nil
}

func (c *Client) Publish(ctx context.Context, queue, id string, body []byte) error {
	return c.publish(ctx, queue, Subject(queue), id, body, nil)
}

func (c *Client) DeadLetter(ctx context.Context, stream, queue string, delivery jetstream.Msg, reason string) error {
	meta, err := delivery.Metadata()
	if err != nil {
		return err
	}
	headers := nats.Header{}
	headers.Set("Kai-Failure-Reason", reason)
	headers.Set("Kai-Source-Sequence", fmt.Sprint(meta.Sequence.Stream))
	headers.Set("Kai-Source-Stream", meta.Stream)
	id := fmt.Sprintf("%s:%d", meta.Stream, meta.Sequence.Stream)
	if err := c.publish(ctx, stream, DeadSubject(queue), id, delivery.Data(), headers); err != nil {
		return err
	}
	return delivery.DoubleAck(ctx)
}

func (c *Client) publish(ctx context.Context, stream, subject, id string, body []byte, headers nats.Header) error {
	if headers == nil {
		headers = nats.Header{}
	}
	headers.Set("Content-Type", "application/json")
	request := &nats.Msg{Subject: subject, Header: headers, Data: body}
	_, err := c.JS.PublishMsg(ctx, request,
		jetstream.WithExpectStream(stream), jetstream.WithMsgID(id), jetstream.WithRetryAttempts(0))
	return err
}

// RejectsPublish reports broker responses that definitively refused the message.
// A lost confirmation is ambiguous and does not turn into a failed run here.
func RejectsPublish(err error) bool {
	if errors.Is(err, errUnroutable) || errors.Is(err, jetstream.ErrNoStreamResponse) || errors.Is(err, nats.ErrMaxPayload) {
		return true
	}
	var apiError *jetstream.APIError
	if errors.As(err, &apiError) {
		switch apiError.ErrorCode {
		case 10060, 10077, 10054: // expected stream mismatch, stream limits, message size limit
			return true
		}
	}
	return false
}

// KeepAlive renews a delivery while processing runs locally.
func KeepAlive(ctx context.Context, msg jetstream.Msg) func() {
	ctx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(AckInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				_ = msg.InProgress()
			}
		}
	}()
	return func() {
		cancel()
		<-done
	}
}

type natsDelivery struct {
	msg         jetstream.Msg
	client      *Client
	queue, dead string
}

func (d natsDelivery) Data() []byte                  { return d.msg.Data() }
func (d natsDelivery) Ack(ctx context.Context) error { return d.msg.DoubleAck(ctx) }
func (d natsDelivery) Reject(ctx context.Context, reason string) error {
	return d.client.DeadLetter(ctx, d.dead, d.queue, d.msg, reason)
}
func (c *Client) ConsumeOrdered(ctx context.Context, queue, dead string, handle func(Delivery) error) error {
	startup, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	consumer, err := c.JS.Consumer(startup, queue, ConsumerName)
	if err != nil {
		return err
	}
	config := consumer.CachedInfo().Config
	if config.AckPolicy != jetstream.AckExplicitPolicy || config.MaxAckPending != 1 ||
		config.FilterSubject != Subject(queue) ||
		config.AckWait != AckWait || config.MaxDeliver != -1 {
		return errors.New("checkpoint consumer must use the provisioned ordered work queue settings")
	}
	messages, err := consumer.Messages(jetstream.PullMaxMessages(1))
	if err != nil {
		return err
	}
	defer messages.Stop()

	for {
		delivery, err := messages.Next(jetstream.NextContext(ctx))
		if err != nil {
			return err
		}
		if err := func() error {
			defer KeepAlive(ctx, delivery)()
			return handle(natsDelivery{delivery, c, queue, dead})
		}(); err != nil {
			return err
		}
	}
}
