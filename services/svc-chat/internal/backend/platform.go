package backend

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/JustKiet/kai-desktop/services/svc-chat/internal/app"
)

type Platform struct {
	conversation string
	agent        string
	knowledge    string
	identity     *auth.ServiceIdentity
	client       *http.Client
}

func NewPlatform(identity *auth.ServiceIdentity, conversation, agent, knowledge string) (*Platform, error) {
	if err := validateURL("CONVERSATION_SERVICE_URL", conversation); err != nil {
		return nil, err
	}
	if err := validateURL("AGENT_SERVICE_URL", agent); err != nil {
		return nil, err
	}
	if knowledge != "" {
		if err := validateURL("KNOWLEDGE_SERVICE_URL", knowledge); err != nil {
			return nil, err
		}
	}
	return &Platform{
		conversation: strings.TrimRight(conversation, "/"), agent: strings.TrimRight(agent, "/"),
		knowledge: strings.TrimRight(knowledge, "/"), identity: identity, client: newClient(),
	}, nil
}

func validateURL(setting, address string) error {
	parsed, err := url.Parse(address)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") ||
		parsed.Hostname() == "" || parsed.User != nil || parsed.Fragment != "" || parsed.RawQuery != "" {
		return fmt.Errorf("%s must be an HTTP(S) URL", setting)
	}
	return nil
}

func newClient() *http.Client {
	return &http.Client{
		Timeout: 10 * time.Second,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func (p *Platform) request(ctx context.Context, user, method, address string, body, result any) error {
	var bytesBody []byte
	if body != nil {
		var err error
		bytesBody, err = json.Marshal(body)
		if err != nil {
			return err
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, address, bytes.NewReader(bytesBody))
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set(auth.IdentityHeader, p.identity.Mint(user))
	resp, err := p.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return app.DependencyStatus(resp.StatusCode)
	}
	if result == nil {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return nil
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(result)
}

func (p *Platform) CheckAgent(ctx context.Context, user, agent string) (bool, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	err := p.request(ctx, user, http.MethodGet, p.agent+"/agents/"+url.PathEscape(agent), nil, nil)
	switch err {
	case nil:
		return true, nil
	case app.DependencyStatus(http.StatusForbidden), app.DependencyStatus(http.StatusNotFound):
		return false, nil
	default:
		return false, err
	}
}

func (p *Platform) PendingDocuments(ctx context.Context, user string, ids []string) ([]string, error) {
	if p.knowledge == "" {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var response struct {
		Documents []struct {
			Title  string `json:"title"`
			Status string `json:"status"`
		} `json:"documents"`
	}
	values := url.Values{"ids": {strings.Join(ids, ",")}}
	err := p.request(ctx, user, http.MethodGet, p.knowledge+"/internal/documents/status?"+values.Encode(), nil, &response)
	if err != nil {
		return nil, err
	}
	var pending []string
	for _, document := range response.Documents {
		if document.Status != "COMPLETED" {
			pending = append(pending, document.Title)
		}
	}
	return pending, nil
}

func (p *Platform) CreateConversation(ctx context.Context, user, title, project string) (string, error) {
	body := struct {
		Title   string `json:"title"`
		Project string `json:"project_id,omitempty"`
	}{title, project}
	var response struct {
		ID string `json:"id"`
	}
	err := p.request(ctx, user, http.MethodPost, p.conversation+"/conversations", body, &response)
	if err == nil && response.ID == "" {
		err = fmt.Errorf("Conversation returned an empty ID")
	}
	return response.ID, err
}

func (p *Platform) RenameConversation(ctx context.Context, user, conversation, title string) error {
	return p.request(ctx, user, http.MethodPatch, p.conversation+"/conversations/"+url.PathEscape(conversation),
		map[string]string{"title": title}, nil)
}

func (p *Platform) SaveTurn(ctx context.Context, job app.Job, content string, documents []string) (*int, error) {
	body := struct {
		Role               string   `json:"role"`
		Content            string   `json:"content"`
		RunID              string   `json:"run_id"`
		AgentID            *string  `json:"agent_id,omitempty"`
		MentionedDocuments []string `json:"mentioned_document_ids,omitempty"`
	}{"user", content, job.RunID, job.AgentID, documents}
	var response struct {
		TurnSeq *int `json:"turn_seq"`
	}
	address := p.conversation + "/conversations/" + url.PathEscape(job.ConversationID) + "/messages"
	err := p.request(ctx, job.UserID, http.MethodPost, address, body, &response)
	if err != nil && ctx.Err() == nil {
		status, isStatus := err.(app.DependencyStatus)
		if !isStatus || int(status) >= 500 {
			// Conversation de-duplicates turn writes by run ID.
			err = p.request(ctx, job.UserID, http.MethodPost, address, body, &response)
		}
	}
	return response.TurnSeq, err
}
