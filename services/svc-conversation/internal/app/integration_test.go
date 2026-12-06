package app_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/libs/platform-queue"
	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/app"
	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/artifact"
	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/data"
	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/queue"
	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
)

const (
	owner = "alice"
	other = "bob"
)

type resolver struct{}

func (resolver) BySubject(_ context.Context, sub string) (auth.PrincipalRecord, error) {
	return resolve(sub)
}

func (resolver) ByUserID(_ context.Context, id string) (auth.PrincipalRecord, error) {
	return resolve(id)
}

func resolve(id string) (auth.PrincipalRecord, error) {
	if id == "disabled" {
		return auth.PrincipalRecord{}, auth.ErrDeactivated
	}
	if id != owner && id != other {
		return auth.PrincipalRecord{}, auth.ErrNotFound
	}
	return auth.PrincipalRecord{UserID: id}, nil
}

func openTestStore(t *testing.T, dsn string) (*data.Store, string) {
	t.Helper()
	admin, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = admin.Close() })
	name := "conversation_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if _, err := admin.ExecContext(t.Context(), "CREATE SCHEMA "+name); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := admin.Exec("DROP SCHEMA " + name + " CASCADE"); err != nil {
			t.Error(err)
		}
	})
	address, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	query := address.Query()
	query.Set("search_path", name)
	address.RawQuery = query.Encode()
	store, err := data.Open(t.Context(), address.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	return store, address.String()
}

func makeCredentials(t *testing.T) (auth.Authenticator, string) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	jwks := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []map[string]string{{
			"kid": "test", "kty": "RSA", "use": "sig", "alg": "RS256",
			"n": base64.RawURLEncoding.EncodeToString(key.N.Bytes()), "e": "AQAB",
		}}})
	}))
	t.Cleanup(jwks.Close)
	const issuer = "https://conversations.example.test"
	tokens, err := auth.NewTokenValidator(issuer, "kai-desktop", "kai-api", jwks.URL)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	token := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{
		"iss": issuer, "aud": "kai-api", "sub": owner, "jti": "test",
		"iat": now.Unix(), "exp": now.Add(time.Hour).Unix(), "client_id": "kai-desktop", "scope": "openid",
	})
	token.Header["typ"], token.Header["kid"] = "at+jwt", "test"
	bearer, err := token.SignedString(key)
	if err != nil {
		t.Fatal(err)
	}
	identity, err := auth.NewServiceIdentity("conversation-test", strings.Repeat("k", 32))
	if err != nil {
		t.Fatal(err)
	}
	return auth.Authenticator{Tokens: tokens, Identity: identity, Resolver: resolver{}}, bearer
}

func eventually(t *testing.T, check func() bool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for !check() {
		if time.Now().After(deadline) {
			t.Fatal("condition did not become true")
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func TestConversationAgainstPostgresJetStreamAndS3(t *testing.T) {
	dsn, endpoint, natsURL := os.Getenv("CONVERSATION_TEST_DATABASE_URL"), os.Getenv("CONVERSATION_TEST_S3_ENDPOINT"), os.Getenv("CONVERSATION_TEST_NATS_URL")
	if dsn == "" || endpoint == "" || natsURL == "" {
		t.Skip("set the Conversation integration test database, S3 endpoint and NATS URL")
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	store, scopedDSN := openTestStore(t, dsn)
	credentials, bearer := makeCredentials(t)
	public := os.Getenv("CONVERSATION_TEST_S3_PUBLIC_ENDPOINT")
	if public == "" {
		public = endpoint
	}
	storage, err := artifact.NewStorage(artifact.Config{
		Endpoint: endpoint, PublicEndpoint: public, WorkerEndpoint: endpoint, Region: "us-east-1",
		Bucket: os.Getenv("CONVERSATION_TEST_S3_BUCKET"), Key: os.Getenv("CONVERSATION_TEST_S3_ACCESS_KEY"),
		Secret: os.Getenv("CONVERSATION_TEST_S3_SECRET_KEY"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := storage.EnsureBucket(t.Context(), []string{"http://localhost:1420"}, logger); err != nil {
		t.Fatal(err)
	}
	brokerClient, err := platformqueue.Open(natsURL, "", "", "test")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(brokerClient.Close)
	js := brokerClient.JS
	suffix := uuid.NewString()
	broker := &queue.Broker{Client: brokerClient, CheckpointQueue: "checkpoint_test_" + suffix,
		SandboxQueue: "sandbox_test_" + suffix, DeadStream: "dead_test_" + suffix, Logger: logger}
	t.Cleanup(func() {
		for _, name := range []string{broker.CheckpointQueue, broker.SandboxQueue, broker.DeadStream} {
			_ = js.DeleteStream(context.Background(), name)
		}
	})
	topology := platformqueue.Topology{
		Queues: []platformqueue.WorkQueue{
			{Name: broker.CheckpointQueue, MaxAckPending: 1}, {Name: broker.SandboxQueue, MaxAckPending: 1},
		},
		DeadStream: broker.DeadStream, DeadBytes: 1 << 20, QueueBytes: 1 << 20, Replicas: 1,
		DeadSubjects: []string{platformqueue.DeadSubject(broker.CheckpointQueue)},
	}
	if err := platformqueue.Provision(t.Context(), js, topology); err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() {
		defer close(done)
		broker.Run(ctx, store)
	}()
	t.Cleanup(func() { stop(); <-done })
	cleaned := make(chan string, 2)
	knowledge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p, err := credentials.Service(r)
		if err != nil || p.UserID == nil || *p.UserID != owner || r.Method != "DELETE" || r.URL.Path != "/internal/documents" {
			t.Error("invalid Knowledge cleanup request")
		}
		cleaned <- r.URL.Query().Get("scope_type") + ":" + r.URL.Query().Get("scope_id")
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	t.Cleanup(knowledge.Close)
	cleanup, err := app.NewKnowledgeClient(knowledge.URL, credentials.Identity)
	if err != nil {
		t.Fatal(err)
	}
	handler := app.New(store, artifact.New(store.Ent.BlobMetadata, storage), app.Config{
		Auth: credentials, HistoryLimit: 500, UploadLimit: 2 << 20,
		ActiveRunWindow: 40 * time.Minute, Documents: cleanup, Sandboxes: broker,
	}, logger).Handler()
	request := func(method, path, caller, body, contentType string, status int, dest any) {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if caller == "bearer" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		} else if caller != "" {
			req.Header.Set(auth.IdentityHeader, credentials.Identity.Mint(caller))
		}
		req.Header.Set("Content-Type", contentType)
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		if res.Code != status {
			t.Fatalf("%s %s returned %d, want %d: %s", method, path, res.Code, status, res.Body.String())
		}
		if dest != nil {
			if err := json.Unmarshal(res.Body.Bytes(), dest); err != nil {
				t.Fatal(err)
			}
		}
	}
	call := func(method, path, caller, body string, status int, dest any) {
		t.Helper()
		request(method, path, caller, body, "application/json", status, dest)
	}
	call("GET", "/health", "", "", 200, nil)
	for _, test := range []struct {
		user   string
		status int
		code   string
	}{
		{"", 401, "UNAUTHENTICATED"},
		{"unsynced", 401, "SYNC_REQUIRED"},
		{"disabled", 403, "ACCOUNT_DEACTIVATED"},
	} {
		var response struct {
			Detail struct {
				Code string `json:"code"`
			} `json:"detail"`
		}
		call("GET", "/conversations", test.user, "", test.status, &response)
		if response.Detail.Code != test.code {
			t.Errorf("auth error code = %q, want %q", response.Detail.Code, test.code)
		}
	}
	var project, thread struct {
		ID     string `json:"id"`
		UserID string `json:"user_id"`
	}
	call("POST", "/projects", "bearer", `{"name":"Nghiên cứu","user_id":"bob"}`, 201, &project)
	if project.UserID != owner {
		t.Fatalf("project owner = %q", project.UserID)
	}
	call("POST", "/conversations", other, fmt.Sprintf(`{"title":"Other","project_id":%q}`, project.ID), 403, nil)
	call("POST", "/conversations", "bearer", fmt.Sprintf(`{"title":"Tiếng Việt","project_id":%q}`, project.ID), 201, &thread)
	path := "/conversations/" + thread.ID
	call("GET", path, other, "", 403, nil)
	var patch struct {
		ProjectID *string `json:"project_id"`
	}
	call("PATCH", path, "bearer", `{"project_id":null}`, 200, &patch)
	if patch.ProjectID != nil {
		t.Fatal("explicit null did not clear the project")
	}
	call("PATCH", path, "bearer", fmt.Sprintf(`{"project_id":%q}`, project.ID), 200, &patch)
	if patch.ProjectID == nil || *patch.ProjectID != project.ID {
		t.Fatal("patch did not reattach the conversation to its project")
	}
	call("PUT", "/internal"+path+"/sandbox", "bearer", `{"sandbox_id":"sandbox-1"}`, 403, nil)
	call("PUT", "/internal"+path+"/sandbox", owner, `{"sandbox_id":"sandbox-1"}`, 200, nil)
	call("GET", "/internal/scopes/project/"+project.ID+"/access", owner, "", 204, nil)
	call("GET", "/internal/scopes/project/"+project.ID+"/access", other, "", 403, nil)
	call("POST", path+"/messages", owner, `{"role":"user","run_id":"run-1","content":"hello"}`, 201, nil)
	call("POST", path+"/messages", owner, `{"role":"user","run_id":"run-1","content":"hello"}`, 201, nil)
	var view struct {
		ActiveRun *data.ActiveRun `json:"active_run"`
		ProjectID *string         `json:"project_id"`
	}
	call("GET", path, "bearer", "", 200, &view)
	if view.ActiveRun == nil || view.ActiveRun.RunID != "run-1" || view.ActiveRun.TurnSeq != 1 {
		t.Fatalf("unexpected active run: %+v", view.ActiveRun)
	}
	var settled struct {
		Settled bool `json:"settled"`
	}
	call("GET", path+"/turns/settled?before_turn_seq=2", owner, "", 200, &settled)
	if settled.Settled {
		t.Fatal("turn settled before checkpoint")
	}
	var reservation artifact.Reservation
	call("POST", "/blobs/upload-url", owner, `{"filename":"result.png","content_type":"image/png"}`, 201, &reservation)
	if !strings.HasPrefix(reservation.URL, strings.TrimRight(endpoint, "/")+"/") {
		t.Fatal("worker presigned URL used the wrong endpoint")
	}
	call("POST", "/blobs/"+reservation.BlobID+"/confirm", other, "", 403, nil)
	call("POST", "/blobs/"+reservation.BlobID+"/confirm", owner, "", 404, nil)
	put, err := http.NewRequestWithContext(t.Context(), "PUT", reservation.URL, strings.NewReader("image-bytes"))
	if err != nil {
		t.Fatal(err)
	}
	put.Header.Set("Content-Type", "image/png")
	blobRequest(t, put, "image-bytes", false)
	var confirmed artifact.Confirmed
	call("POST", "/blobs/"+reservation.BlobID+"/confirm", owner, "", 200, &confirmed)
	if confirmed.Size != 11 || confirmed.Kind != "image" || confirmed.URL == nil ||
		!strings.HasPrefix(*confirmed.URL, strings.TrimRight(public, "/")+"/") {
		t.Fatalf("unexpected artifact confirmation: %+v", confirmed)
	}
	get, err := http.NewRequestWithContext(t.Context(), "GET", *confirmed.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	blobRequest(t, get, "image-bytes", true)
	var multipartBody bytes.Buffer
	writer := multipart.NewWriter(&multipartBody)
	file, err := writer.CreateFormFile("file", "notes.txt")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.WriteString(file, strings.Repeat("a", 1<<20+32)); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	request("POST", "/blobs", "bearer", multipartBody.String(), writer.FormDataContentType(), 201, nil)

	publish := func(runID string, seq int, event string) {
		t.Helper()
		body := fmt.Sprintf(`{"run_id":%q,"conversation_id":%q,"user_id":%q,"seq":%d,"event":%s}`,
			runID, thread.ID, owner, seq, event)
		// Use unique publish IDs here so duplicate application checkpoints also
		// exercise PostgreSQL's idempotence after the broker deduplication window.
		if err := brokerClient.Publish(t.Context(), broker.CheckpointQueue, uuid.NewString(), []byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	blocker, err := sql.Open("postgres", scopedDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer blocker.Close()
	tx, err := blocker.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, "LOCK TABLE checkpoints IN ACCESS EXCLUSIVE MODE"); err != nil {
		t.Fatal(err)
	}
	publish("run-1", 0, `{"type":"TOOL_CALL","tool_calls":[{"id":"done","name":"search","arguments":{}},{"id":"pending","name":"search","arguments":{}}]}`)
	publish("run-1", 1, `{"type":"TOOL_RESULT","tool_call_id":"done","content":"tool result"}`)
	terminal := fmt.Sprintf(`{"type":"COMPLETED","content":"partial","stop_reason":"cancelled","content_blocks":[{"kind":"image","id":"display","blobId":%q}],"artifacts":[{"blob_id":%q,"name":"result.png","mime":"image/png","size":11,"kind":"image","url":"https://expired.example"}]}`, reservation.BlobID, reservation.BlobID)
	publish("run-1", 2, terminal)
	publish("run-1", 2, terminal)
	consumer, err := js.Consumer(ctx, broker.CheckpointQueue, platformqueue.ConsumerName)
	if err != nil {
		t.Fatal(err)
	}
	eventually(t, func() bool {
		info, err := consumer.Info(ctx)
		return err == nil && info.NumAckPending == 1 && info.NumPending == 3
	})
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	eventually(t, func() bool {
		call("GET", path+"/turns/settled?before_turn_seq=2", owner, "", 200, &settled)
		return settled.Settled
	})
	var rich []map[string]any
	call("GET", path+"/messages/rich", "bearer", "", 200, &rich)
	if len(rich) != 4 || rich[0]["content"] != "hello" || rich[1]["step_seq"] != float64(1) || rich[3]["content"] != "partial" {
		t.Fatalf("unexpected rich transcript: %+v", rich)
	}
	metadata := rich[3]["metadata"].(map[string]any)
	url := metadata["artifacts"].([]any)[0].(map[string]any)["url"].(string)
	if metadata["stopReason"] != "cancelled" || !strings.HasPrefix(url, strings.TrimRight(public, "/")+"/") {
		t.Fatalf("unexpected rich metadata: %+v", metadata)
	}
	var replay []map[string]any
	call("GET", path+"/messages?limit=3", owner, "", 200, &replay)
	if len(replay) != 3 || len(replay[0]["tool_calls"].([]any)) != 1 || replay[1]["tool_call_id"] != "done" ||
		replay[2]["interrupted"] != true || replay[2]["metadata"] != nil {
		t.Fatalf("unexpected worker replay: %+v", replay)
	}
	call("POST", path+"/messages", owner, `{"role":"user","run_id":"run-2","content":"discard"}`, 201, nil)
	var truncated data.Truncation
	call("POST", path+"/truncate", "bearer", `{"from_turn_seq":2}`, 200, &truncated)
	if truncated.DeletedMessages != 1 || len(truncated.RunIDs) != 1 || truncated.RunIDs[0] != "run-2" {
		t.Fatalf("unexpected truncation: %+v", truncated)
	}
	publish("run-2", 0, `{"type":"COMPLETED","content":"late reply"}`)
	var turn struct {
		Sequence int `json:"turn_seq"`
	}
	call("POST", path+"/messages", owner, `{"role":"user","run_id":"run-3","content":"keep"}`, 201, &turn)
	if turn.Sequence != 3 {
		t.Fatalf("new turn reused a turn sequence: %d", turn.Sequence)
	}
	publish("run-3", 0, `{"type":"UNKNOWN_TERMINAL"}`)
	eventually(t, func() bool {
		call("GET", path+"/turns/settled?before_turn_seq=4", owner, "", 200, &settled)
		return settled.Settled
	})
	dead, err := js.Stream(ctx, broker.DeadStream)
	if err != nil {
		t.Fatal(err)
	}
	eventually(t, func() bool {
		message, err := dead.GetLastMsgForSubject(ctx, platformqueue.DeadSubject(broker.CheckpointQueue))
		return err == nil && message.Header.Get("Kai-Failure-Reason") != ""
	})
	call("GET", path+"/messages/rich", owner, "", 200, &rich)
	if len(rich) != 5 || rich[4]["content"] != "keep" {
		t.Fatalf("duplicate or late checkpoints changed the transcript: %+v", rich)
	}
	call("DELETE", "/projects/"+project.ID, "bearer", "", 204, nil)
	call("GET", path, "bearer", "", 200, &view)
	if view.ProjectID != nil || view.ActiveRun != nil {
		t.Fatalf("expected detached conversation without an active run: %+v", view)
	}
	call("DELETE", path, "bearer", "", 204, nil)
	call("GET", path, owner, "", 404, nil)
	if len(cleaned) != 2 || <-cleaned != "PROJECT:"+project.ID || <-cleaned != "CONVERSATION:"+thread.ID {
		t.Fatal("expected signed Knowledge cleanup requests for both scopes")
	}
	cleanupStream, err := js.Stream(ctx, broker.SandboxQueue)
	if err != nil {
		t.Fatal(err)
	}
	delivery, err := cleanupStream.GetLastMsgForSubject(ctx, platformqueue.Subject(broker.SandboxQueue))
	if err != nil {
		t.Fatalf("sandbox cleanup was not published: %v", err)
	}
	var sandbox map[string]string
	if err := json.Unmarshal(delivery.Data, &sandbox); err != nil || sandbox["conversation_id"] != thread.ID ||
		sandbox["sandbox_id"] != "sandbox-1" || sandbox["user_id"] != owner {
		t.Fatalf("unexpected sandbox cleanup: %s", delivery.Data)
	}
	verifyConcurrentTurns(t, store)
}

func verifyConcurrentTurns(t *testing.T, store *data.Store) {
	t.Helper()
	thread, err := store.CreateConversation(t.Context(), owner, "Concurrent turns", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	type outcome struct {
		turn int
		run  string
		err  error
	}
	const turns = 8
	results := make(chan outcome, turns)
	for i := range turns {
		go func() {
			run := fmt.Sprintf("concurrent-%d", i)
			message, err := store.CreateMessage(t.Context(), thread.ID, owner, data.MessageInput{
				Role: "user", RunID: &run,
			})
			results <- outcome{turn: message.TurnSeq, run: run, err: err}
		}()
	}
	seen := make(map[int]bool, turns)
	var lastRun string
	for range turns {
		result := <-results
		if result.err != nil || result.turn < 1 || result.turn > turns || seen[result.turn] {
			t.Errorf("unexpected concurrent turn: %+v", result)
		}
		seen[result.turn] = true
		if result.turn == turns {
			lastRun = result.run
		}
	}
	if lastRun == "" {
		t.Fatal("no last run was registered")
	}
	errs := make(chan error, 2)
	go func() {
		errs <- store.HandleCheckpoint(t.Context(), data.Checkpoint{
			RunID: lastRun, ConversationID: thread.ID, UserID: owner, Seq: 0,
			Payload: json.RawMessage(`{"type":"COMPLETED","content":"racing reply"}`),
		})
	}()
	go func() {
		_, err := store.Truncate(t.Context(), thread.ID, owner, turns)
		errs <- err
	}()
	for range 2 {
		if err := <-errs; err != nil {
			t.Fatal(err)
		}
	}
	messages, err := store.ListMessages(t.Context(), thread.ID, 0)
	if err != nil || len(messages) != turns-1 {
		t.Fatalf("truncation left a racing turn: %d messages, %v", len(messages), err)
	}
}

func blobRequest(t *testing.T, req *http.Request, expected string, checkBody bool) {
	t.Helper()
	client := &http.Client{Timeout: 5 * time.Second}
	response, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil || response.StatusCode != 200 || (checkBody && string(body) != expected) {
		t.Fatalf("S3 %s returned %d, body %q, error %v", req.Method, response.StatusCode, body, err)
	}
}
