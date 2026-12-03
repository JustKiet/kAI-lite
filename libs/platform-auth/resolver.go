package platformauth

import (
	"container/list"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const DefaultPrincipalTTL = 30 * time.Second

type HTTPResolver struct {
	baseURL  string
	identity *ServiceIdentity
	client   *http.Client
	ttl      time.Duration
	mu       sync.Mutex
	order    *list.List
	cache    map[string]*list.Element
}

type cachedPrincipal struct {
	path      string
	record    PrincipalRecord
	expiresAt time.Time
}

// NewHTTPResolver caches up to 4096 successful lookups. Zero TTL disables it.
func NewHTTPResolver(baseURL string, identity *ServiceIdentity, ttl time.Duration) (*HTTPResolver, error) {
	if !validHTTPURL(baseURL) || identity == nil || ttl < 0 {
		return nil, errors.New("identity URL, signing credentials and nonnegative cache TTL are required")
	}
	return &HTTPResolver{baseURL: strings.TrimRight(baseURL, "/"), identity: identity,
		client: serviceHTTPClient(), ttl: ttl, order: list.New(), cache: make(map[string]*list.Element)}, nil
}

func (r *HTTPResolver) BySubject(ctx context.Context, sub string) (PrincipalRecord, error) {
	return r.lookup(ctx, "/internal/principals/by-sub/", sub)
}

func (r *HTTPResolver) ByUserID(ctx context.Context, id string) (PrincipalRecord, error) {
	return r.lookup(ctx, "/internal/principals/", id)
}

func (r *HTTPResolver) lookup(ctx context.Context, prefix, id string) (PrincipalRecord, error) {
	if id == "" || id == "." || id == ".." {
		return PrincipalRecord{}, ErrNotFound
	}
	path := prefix + url.PathEscape(id)
	if record, ok := r.cached(path); ok {
		return record, nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, r.baseURL+path, nil)
	if err != nil {
		return PrincipalRecord{}, fmt.Errorf("%w: %v", ErrLookup, err)
	}
	req.Header.Set(IdentityHeader, r.identity.Mint(""))
	resp, err := r.client.Do(req)
	if err != nil {
		return PrincipalRecord{}, fmt.Errorf("%w: %v", ErrLookup, err)
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusNotFound:
		return PrincipalRecord{}, ErrNotFound
	case http.StatusGone:
		return PrincipalRecord{}, ErrDeactivated
	case http.StatusOK:
		var record PrincipalRecord
		if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&record); err != nil || record.UserID == "" {
			return PrincipalRecord{}, fmt.Errorf("%w: invalid identity response", ErrLookup)
		}
		if r.ttl > 0 {
			r.remember(path, record)
		}
		return record, nil
	default:
		return PrincipalRecord{}, fmt.Errorf("%w: identity HTTP %d", ErrLookup, resp.StatusCode)
	}
}

func cloneRecord(record PrincipalRecord) PrincipalRecord {
	for _, field := range []**string{&record.Subject, &record.Username, &record.Email, &record.OrganizationID, &record.OrgRole} {
		if *field != nil {
			value := **field
			*field = &value
		}
	}
	record.Groups = append([]GroupMembership{}, record.Groups...)
	return record
}

func (r *HTTPResolver) cached(path string) (PrincipalRecord, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if elem := r.cache[path]; elem != nil {
		entry := elem.Value.(cachedPrincipal)
		if time.Now().Before(entry.expiresAt) {
			r.order.MoveToFront(elem)
			return cloneRecord(entry.record), true
		}
		r.order.Remove(elem)
		delete(r.cache, path)
	}
	return PrincipalRecord{}, false
}

func (r *HTTPResolver) remember(path string, record PrincipalRecord) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if elem := r.cache[path]; elem != nil {
		r.order.Remove(elem)
	}
	r.cache[path] = r.order.PushFront(cachedPrincipal{path, cloneRecord(record), time.Now().Add(r.ttl)})
	if r.order.Len() > 4096 {
		entry := r.order.Remove(r.order.Back()).(cachedPrincipal)
		delete(r.cache, entry.path)
	}
}
