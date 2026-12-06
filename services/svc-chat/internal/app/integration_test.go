package app_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/libs/platform-queue"
	"github.com/JustKiet/kai-desktop/services/svc-chat/internal/app"
	"github.com/JustKiet/kai-desktop/services/svc-chat/internal/backend"
	"github.com/JustKiet/kai-desktop/services/svc-chat/internal/runstore"
	"github.com/JustKiet/kai-desktop/services/svc-chat/internal/transport"
	"github.com/google/uuid"
	"github.com/nats-io/nats.go/jetstream"
	"github.com/redis/go-redis/v9"
)

type testResolver struct{}

func (testResolver) BySubject(context.Context, string) (auth.PrincipalRecord, error) {
	return auth.PrincipalRecord{}, auth.ErrNotFound
}

func (testResolver) ByUserID(_ context.Context, id string) (auth.PrincipalRecord, error) {
	return auth.PrincipalRecord{UserID: id}, nil
}

func TestChatAgainstPostgresJetStreamAndRedis(t *testing.T) {
	dsn, natsURL, redisURL := os.Getenv("CHAT_TEST_DATABASE_URL"), os.Getenv("CHAT_TEST_NATS_URL"), os.Getenv("CHAT_TEST_REDIS_URL")
	if dsn == "" || natsURL == "" || redisURL == "" {
		t.Skip("set CHAT_TEST_DATABASE_URL, CHAT_TEST_NATS_URL, and CHAT_TEST_REDIS_URL")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	suffix := strings.ReplaceAll(uuid.NewString(), "-", "")
	store := openTestStore(t, ctx, dsn, "chat_"+suffix)

	redisOptions, err := redis.ParseURL(redisURL)
	if err != nil {
		t.Fatal(err)
	}
	client := redis.NewClient(redisOptions)
	defer client.Close()
	streams := &transport.Streams{Client: client, Reader: client, Prefix: "chat:" + suffix + ":", CancelChannel: "cancel:" + suffix, FailureTTL: time.Minute}
	defer func() {
		keys, _ := client.Keys(context.Background(), streams.Prefix+"*").Result()
		if len(keys) != 0 {
			_ = client.Del(context.Background(), keys...).Err()
		}
	}()

	brokerClient, err := platformqueue.Open(natsURL, "", "", "test")
	if err != nil {
		t.Fatal(err)
	}
	defer brokerClient.Close()
	broker := &transport.Broker{Client: brokerClient, WorkerQueue: "llm_" + suffix, CheckpointQueue: "checkpoint_" + suffix}
	workQueues := []platformqueue.WorkQueue{
		{Name: broker.WorkerQueue, MaxAckPending: 8}, {Name: broker.CheckpointQueue, MaxAckPending: 1},
	}
	topology := platformqueue.Topology{
		Queues: workQueues, DeadStream: "dead_" + suffix, QueueBytes: 1 << 20, DeadBytes: 1 << 20, Replicas: 1,
		DeadSubjects: []string{platformqueue.DeadSubject(broker.WorkerQueue), platformqueue.DeadSubject(broker.CheckpointQueue)},
	}
	js := brokerClient.JS
	defer func() {
		for _, name := range []string{broker.WorkerQueue, broker.CheckpointQueue, topology.DeadStream} {
			_ = js.DeleteStream(context.Background(), name)
		}
	}()
	if err := platformqueue.Provision(ctx, js, topology); err != nil {
		t.Fatal(err)
	}

	key := strings.Repeat("a", 32)
	chatIdentity, err := auth.NewServiceIdentity("svc-chat", key)
	if err != nil {
		t.Fatal(err)
	}
	caller, err := auth.NewServiceIdentity("test-client", key)
	if err != nil {
		t.Fatal(err)
	}
	const user, stranger = "owner", "somebody-else"
	const conversation = "9af6ca90-cf33-4f24-aa99-b38e0f3828ea"
	type savedMessage struct {
		RunID string   `json:"run_id"`
		Docs  []string `json:"mentioned_document_ids"`
	}
	var saved atomic.Pointer[savedMessage]
	var rejectNext atomic.Bool
	var disconnect atomic.Pointer[context.CancelFunc]
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if !strings.HasPrefix(r.URL.Path, "/models/") {
			claims, err := chatIdentity.Verify(r.Header.Get(auth.IdentityHeader))
			if err != nil || claims.Service != "svc-chat" || claims.UserID == nil || *claims.UserID != user {
				t.Error("upstream request did not carry the acting user's platform identity")
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
		}
		switch r.URL.Path {
		case "/agents/hidden":
			w.WriteHeader(http.StatusNotFound)
		case "/agents/allowed":
			io.WriteString(w, `{}`)
		case "/internal/documents/status":
			if r.URL.Query().Get("ids") == "pending" {
				io.WriteString(w, `{"documents":[{"title":"Import in progress","status":"PROCESSING"}]}`)
			} else {
				io.WriteString(w, `{"documents":[{"title":"Ready doc","status":"COMPLETED"}]}`)
			}
		case "/models/moderations":
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["input"] == "Blocked" {
				io.WriteString(w, `{"results":[{"flagged":true,"categories":{"harassment/threatening":true}}]}`)
			} else {
				io.WriteString(w, `{"results":[{"flagged":false}]}`)
			}
		case "/models/chat/completions":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["model"] == "title" {
				io.WriteString(w, `{"choices":[{"message":{"content":"Chat test title"}}]}`)
			} else {
				io.WriteString(w, `{"choices":[{"message":{"content":"{\"jailbreak\":false,\"confidence\":0.9}"}}]}`)
			}
		case "/conversations":
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["title"] != "Chat test title" || body["project_id"] != "project" {
				t.Errorf("conversation creation got %v", body)
			}
			io.WriteString(w, `{"id":"`+conversation+`"}`)
		case "/conversations/" + conversation + "/messages":
			turn := new(savedMessage)
			if err := json.NewDecoder(r.Body).Decode(turn); err != nil {
				t.Errorf("decode saved turn: %v", err)
			}
			saved.Store(turn)
			if rejectNext.Swap(false) {
				if err := js.DeleteStream(r.Context(), broker.WorkerQueue); err != nil {
					t.Errorf("delete disposable worker queue: %v", err)
				}
			}
			if stop := disconnect.Swap(nil); stop != nil {
				(*stop)()
			}
			io.WriteString(w, `{"turn_seq":7}`)
		default:
			t.Errorf("unexpected upstream route %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()

	platform, err := backend.NewPlatform(chatIdentity, upstream.URL, upstream.URL, upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	models, err := backend.NewModels(backend.ModelConfig{
		Base: upstream.URL + "/models", TitleModel: "title", JailbreakModel: "classifier",
		Threshold: 0.7, ModerateInput: true, FailClosed: true, Logger: logger,
	})
	if err != nil {
		t.Fatal(err)
	}
	service := &app.Application{
		Config: app.Config{
			Auth:     auth.Authenticator{Identity: chatIdentity, Resolver: testResolver{}},
			OwnerTTL: time.Hour, RelayLimit: 5 * time.Second, Poll: 50 * time.Millisecond, Batch: 4,
		},
		Platform: platform, Models: models, Runs: store, Events: streams, Prepare: broker.Prepare, Logger: logger,
	}
	handler := service.Handler()
	request := func(method, path, actor, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequestWithContext(ctx, method, path, strings.NewReader(body))
		if actor != "" {
			r.Header.Set(auth.IdentityHeader, caller.Mint(actor))
		}
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, r)
		return response
	}

	for _, row := range []struct {
		actor, body string
		code        int
		detail      string
	}{
		{"", `{"content":"unauthenticated"}`, 401, "UNAUTHENTICATED"},
		{user, `{"agent_id":"hidden","content":"denied"}`, 403, "Agent not available"},
		{user, `{"content":"Blocked"}`, 400, "harassment_threatening"},
		{user, `{"content":"Look up a page","mentioned_documents":[{"document_id":"pending","document_name":"Import in progress","mention_type":"page"}]}`, 409, "DOCUMENTS_NOT_READY"},
		{user, `{"content":"Invalid","page_context":{"type":"test"}}`, 422, "value_error"},
	} {
		response := request("POST", "/chat/query", row.actor, row.body)
		if response.Code != row.code || !strings.Contains(response.Body.String(), row.detail) {
			t.Fatalf("wanted %d %s, got %d %s", row.code, row.detail, response.Code, response.Body)
		}
	}
	if saved.Load() != nil {
		t.Fatal("preflight refusal saved a turn")
	}

	submitted := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		submitted <- request("POST", "/chat/query", user, `{
			"content":"Ready to run","agent_id":"allowed","project_id":"project","user_id":"spoof",
			"mentioned_documents":[{"document_id":"doc1","document_name":"Ready doc","mention_type":"page","page_number":2}],
			"page_context":{"pathname":"/project","type":"project","title":"Project","summary":"Overview","data":{"large":9007199254740993}}
		}`)
	}()
	body := receiveJob(t, ctx, js, broker.WorkerQueue)
	var job app.Job
	err = json.Unmarshal(body, &job)
	turn := saved.Load()
	if err != nil || turn == nil || turn.RunID != job.RunID || !reflect.DeepEqual(turn.Docs, []string{"doc1"}) ||
		job.ConversationID != conversation || job.UserID != user || job.AgentID == nil || *job.AgentID != "allowed" ||
		job.TurnSeq == nil || *job.TurnSeq != 7 || len(job.MentionedDocuments) != 1 || job.PageContext == nil ||
		!strings.Contains(string(body), "9007199254740993") || strings.Contains(string(body), "Ready to run") {
		t.Fatalf("unexpected Worker job %s", body)
	}
	run := job.RunID
	runPath := "/chat/runs/" + run
	if response := request("GET", runPath+"/stream", stranger, ""); response.Code != http.StatusNotFound {
		t.Fatalf("non-owner replay returned %d", response.Code)
	}
	if response := request("POST", runPath+"/cancel", stranger, ""); response.Code != http.StatusNotFound {
		t.Fatalf("non-owner cancel returned %d", response.Code)
	}

	pubsub := client.Subscribe(ctx, streams.CancelChannel)
	defer pubsub.Close()
	if _, err := pubsub.Receive(ctx); err != nil {
		t.Fatal(err)
	}
	if response := request("POST", runPath+"/cancel", user, ""); response.Code != http.StatusAccepted {
		t.Fatalf("owner cancel returned %d", response.Code)
	}
	control, err := pubsub.ReceiveMessage(ctx)
	if err != nil || control.Payload != `{"run_id":"`+run+`"}` {
		t.Fatalf("got cancellation %v, %v", control, err)
	}

	publish := func(run, event string) string {
		t.Helper()
		id, err := client.XAdd(ctx, &redis.XAddArgs{Stream: streams.Prefix + run, Values: map[string]string{"data": event}}).Result()
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	delta := publish(run, `{"type":"DELTA","content":"partial"}`)
	done := publish(run, `{"type":"COMPLETED","stop_reason":"cancelled"}`)
	select {
	case response := <-submitted:
		raw := response.Body.String()
		if response.Code != http.StatusOK || response.Header().Get("Content-Type") != "text/event-stream" ||
			!strings.Contains(raw, `"type":"START"`) || !strings.Contains(raw, `"run_id":"`+run+`"`) ||
			!strings.Contains(raw, "id: "+delta) || !strings.Contains(raw, "data: [DONE]") {
			t.Fatalf("unexpected initial stream: %d %s", response.Code, raw)
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	replay := request("GET", runPath+"/stream?from_id="+delta, user, "")
	if replay.Code != http.StatusOK || strings.Contains(replay.Body.String(), "partial") || !strings.Contains(replay.Body.String(), "id: "+done) {
		t.Fatalf("unexpected cursor replay: %d %s", replay.Code, replay.Body)
	}
	if response := request("GET", runPath+"/stream?from_id=$", user, ""); response.Code != http.StatusUnprocessableEntity {
		t.Fatalf("invalid cursor returned %d", response.Code)
	}

	legacy := uuid.New()
	if err := client.Set(ctx, streams.Prefix+legacy.String()+":owner", user, time.Minute).Err(); err != nil {
		t.Fatal(err)
	}
	publish(legacy.String(), `{"type":"COMPLETED"}`)
	legacyPath := "/chat/runs/" + legacy.String() + "/stream"
	if response := request("GET", legacyPath, user, ""); response.Code != http.StatusOK || !strings.Contains(response.Body.String(), "[DONE]") {
		t.Fatalf("legacy run did not replay: %d %s", response.Code, response.Body)
	}
	if err := store.Record(ctx, legacy, user, time.Now().Add(-time.Second)); err != nil {
		t.Fatal(err)
	}
	if response := request("GET", legacyPath, user, ""); response.Code != http.StatusNotFound {
		t.Fatalf("expired Ent record allowed replay: %d %s", response.Code, response.Body)
	}

	rejectNext.Store(true)
	response := request("POST", "/chat/query", user, `{"content":"Another turn","conversation_id":"`+conversation+`"}`)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"type":"ERROR"`) {
		t.Fatalf("missing terminal event for unroutable job: %d %s", response.Code, response.Body)
	}
	checkpoint := receiveJob(t, ctx, js, broker.CheckpointQueue)
	if !strings.Contains(string(checkpoint), `"run_id":"`+saved.Load().RunID+`"`) || !strings.Contains(string(checkpoint), `"type":"ERROR"`) {
		t.Fatalf("unexpected rejection checkpoint: %s", checkpoint)
	}

	if err := platformqueue.Provision(ctx, js, topology); err != nil {
		t.Fatal(err)
	}

	disconnectedCtx, stop := context.WithCancel(ctx)
	defer stop()
	disconnect.Store(&stop)
	disconnected := httptest.NewRequestWithContext(disconnectedCtx, http.MethodPost, "/chat/query",
		strings.NewReader(`{"content":"Disconnect during write","conversation_id":"`+conversation+`"}`))
	disconnected.Header.Set(auth.IdentityHeader, caller.Mint(user))
	handler.ServeHTTP(httptest.NewRecorder(), disconnected)
	published := receiveJob(t, ctx, js, broker.WorkerQueue)
	if disconnectedCtx.Err() == nil || !strings.Contains(string(published), `"run_id":"`+saved.Load().RunID+`"`) {
		t.Fatalf("accepted turn was not dispatched across a disconnect: %s", published)
	}
}

func openTestStore(t *testing.T, ctx context.Context, dsn, namespace string) *runstore.Store {
	t.Helper()
	address, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.ExecContext(ctx, "CREATE SCHEMA "+namespace); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := db.ExecContext(cleanup, "DROP SCHEMA "+namespace+" CASCADE"); err != nil {
			t.Errorf("clean up test schema: %v", err)
		}
	})
	params := address.Query()
	params.Set("search_path", namespace)
	address.RawQuery = params.Encode()
	store, err := runstore.Open(ctx, address.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	return store
}

func receiveJob(t *testing.T, ctx context.Context, js jetstream.JetStream, queue string) []byte {
	t.Helper()
	consumer, err := js.Consumer(ctx, queue, platformqueue.ConsumerName)
	if err != nil {
		t.Fatal(err)
	}
	messages, err := consumer.Messages(jetstream.PullMaxMessages(1))
	if err != nil {
		t.Fatal(err)
	}
	defer messages.Stop()
	message, err := messages.Next(jetstream.NextContext(ctx))
	if err != nil {
		t.Fatalf("receive from %s: %v", queue, err)
	}
	if err := message.DoubleAck(ctx); err != nil {
		t.Fatal(err)
	}
	if message.Headers().Get("Content-Type") != "application/json" || message.Headers().Get(jetstream.MsgIDHeader) == "" {
		t.Fatalf("unexpected JetStream message headers: %v", message.Headers())
	}
	return message.Data()
}
