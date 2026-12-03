package identity

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Accounts uses a dedicated Authentik API credential for account lifecycle.
type Accounts struct {
	base, token string
	public      url.URL
	client      *http.Client
}

func NewAccounts(base, issuer, token string) (*Accounts, error) {
	backend, err := url.Parse(base)
	if err != nil || !accountURL(backend) {
		return nil, errors.New("invalid AUTHENTIK_API_URL")
	}
	public, err := url.Parse(issuer)
	if err != nil || !accountURL(public) {
		return nil, errors.New("invalid AUTHENTIK_ISSUER")
	}
	if strings.TrimSpace(token) == "" {
		return nil, errors.New("Authentik API token is required")
	}
	public.Path, public.RawPath = "", ""
	return &Accounts{strings.TrimRight(base, "/"), token, *public, &http.Client{
		Timeout: 5 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}}, nil
}

func accountURL(u *url.URL) bool {
	return u != nil && u.Host != "" && (u.Scheme == "http" || u.Scheme == "https") &&
		u.User == nil && u.RawQuery == "" && u.Fragment == ""
}

const usersAPI = "/api/v3/core/users/"

func (a *Accounts) call(ctx context.Context, method, path string, input, output any) error {
	var body io.Reader
	if input != nil {
		data, err := json.Marshal(input)
		if err != nil {
			return err
		}
		body = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, a.base+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+a.token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := a.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("Authentik account API %s returned HTTP %d", method, resp.StatusCode)
	}
	if output != nil {
		return json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(output)
	}
	_, err = io.Copy(io.Discard, io.LimitReader(resp.Body, 16<<10))
	return err
}

func (a *Accounts) existing(ctx context.Context, email string) (bool, error) {
	var result struct {
		Pagination struct{ Count int } `json:"pagination"`
		Results    []struct{ PK int64 }
	}
	for _, filter := range []string{"email", "username"} {
		query := url.Values{filter: {email}, "page_size": {"1"}, "include_groups": {"false"}, "include_roles": {"false"}}
		if err := a.call(ctx, http.MethodGet, usersAPI+"?"+query.Encode(), nil, &result); err != nil {
			return false, err
		}
		if len(result.Results) > 0 || result.Pagination.Count > 0 {
			return true, nil
		}
	}
	return false, nil
}

func (a *Accounts) create(ctx context.Context, email, name string) (string, error) {
	if name == "" {
		name = email
	}
	var user struct{ PK int64 }
	err := a.call(ctx, http.MethodPost, usersAPI, object{
		"username": email, "email": email, "name": name, "type": "internal", "is_active": true,
		"path": "users/kai",
	}, &user)
	if err != nil {
		return "", err
	}
	if user.PK <= 0 {
		return "", errors.New("invalid Authentik user ID")
	}
	return strconv.FormatInt(user.PK, 10), nil
}

func (a *Accounts) setupLink(ctx context.Context, subject string) (string, error) {
	var data struct{ Link string }
	err := a.call(ctx, http.MethodPost, usersAPI+subject+"/recovery/", object{"token_duration": "hours=24"}, &data)
	if err != nil {
		return "", err
	}
	link, err := url.Parse(data.Link)
	if err != nil || !strings.HasPrefix(link.Path, "/if/flow/") || link.RawQuery == "" {
		return "", errors.New("invalid Authentik account setup link")
	}
	public := a.public
	public.Path, public.RawPath, public.RawQuery = link.Path, link.RawPath, link.RawQuery
	return public.String(), nil
}

func (a *Accounts) setEnabled(ctx context.Context, subject string, active bool) error {
	id, err := strconv.ParseInt(subject, 10, 64)
	if err != nil || id <= 0 || strconv.FormatInt(id, 10) != subject {
		return errors.New("Authentik account operations require User ID as the OIDC subject")
	}
	return a.call(ctx, http.MethodPatch, usersAPI+subject+"/", object{"is_active": active}, nil)
}
