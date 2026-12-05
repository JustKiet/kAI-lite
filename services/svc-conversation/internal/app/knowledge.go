package app

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
)

type KnowledgeClient struct {
	endpoint string
	identity *auth.ServiceIdentity
	client   *http.Client
}

func NewKnowledgeClient(base string, identity *auth.ServiceIdentity) (*KnowledgeClient, error) {
	address, err := url.Parse(base)
	if err != nil || address.Hostname() == "" || (address.Scheme != "http" && address.Scheme != "https") ||
		address.User != nil || address.RawQuery != "" || address.Fragment != "" {
		return nil, fmt.Errorf("invalid Knowledge service URL")
	}
	client := &http.Client{
		Timeout: 10 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	return &KnowledgeClient{strings.TrimRight(base, "/") + "/internal/documents", identity, client}, nil
}

func (k *KnowledgeClient) DeleteScope(ctx context.Context, scope, id, userID string) error {
	query := url.Values{"scope_type": {scope}, "scope_id": {id}}
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, k.endpoint+"?"+query.Encode(), nil)
	if err != nil {
		return err
	}
	req.Header.Set(auth.IdentityHeader, k.identity.Mint(userID))
	response, err := k.client.Do(req)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return fmt.Errorf("Knowledge cleanup returned HTTP %d", response.StatusCode)
	}
	return nil
}
