package platformauth

import (
	"context"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// TokenClaims contains the user and workspace attributes in the OIDC access token.
type TokenClaims struct {
	jwt.RegisteredClaims
	Username      string   `json:"preferred_username"`
	Email         string   `json:"email"`
	EmailVerified bool     `json:"email_verified"`
	Name          string   `json:"name"`
	Groups        []string `json:"groups"`
	Scope         string   `json:"scope"`
	Scopes        []string `json:"scp"`
	ClientID      string   `json:"client_id"`
	Actor         any      `json:"act"`
}

type TokenValidator struct {
	localKey *rsa.PublicKey
	localKID string
	parser   *jwt.Parser
	clientID string
	jwksURL  string
	client   *http.Client

	mu          sync.RWMutex
	refresh     sync.Mutex
	keys        map[string]*rsa.PublicKey
	validUntil  time.Time
	nextRefresh time.Time
}

func validHTTPURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && u.Host != "" && (u.Scheme == "https" || u.Scheme == "http") &&
		u.User == nil && u.RawQuery == "" && u.Fragment == ""
}

// NewTokenValidator validates Authelia's RFC 9068 user access tokens.
// An explicit JWKS URL allows a private backchannel while the issuer stays exact.
func NewTokenValidator(issuer, clientID, audience, jwksURL string) (*TokenValidator, error) {
	if !validHTTPURL(issuer) || !strings.HasPrefix(issuer, "https://") ||
		strings.TrimSpace(clientID) == "" || strings.TrimSpace(audience) == "" {
		return nil, errors.New("OIDC_ISSUER (HTTPS), OIDC_CLIENT_ID and OIDC_AUDIENCE are required")
	}
	if jwksURL == "" {
		jwksURL = strings.TrimRight(issuer, "/") + "/jwks.json"
	}
	if !validHTTPURL(jwksURL) {
		return nil, errors.New("invalid OIDC_JWKS_URL")
	}
	return &TokenValidator{
		clientID: clientID, jwksURL: jwksURL, client: serviceHTTPClient(),
		parser: jwt.NewParser(jwt.WithValidMethods([]string{"RS256"}), jwt.WithIssuer(issuer),
			jwt.WithAudience(audience), jwt.WithExpirationRequired(), jwt.WithIssuedAt()),
	}, nil
}

func (v *TokenValidator) Validate(ctx context.Context, raw string) (TokenClaims, error) {
	var claims TokenClaims
	if len(raw) > 16<<10 {
		return claims, errors.New("access token is too large")
	}
	_, err := v.parser.ParseWithClaims(raw, &claims, func(token *jwt.Token) (any, error) {
		typ, _ := token.Header["typ"].(string)
		if !strings.EqualFold(typ, "at+jwt") && !strings.EqualFold(typ, "application/at+jwt") {
			return nil, errors.New("expected a JWT access token")
		}
		kid, _ := token.Header["kid"].(string)
		if kid == "" {
			return nil, errors.New("signing key ID is required")
		}
		if v.localKey != nil {
			if kid != v.localKID {
				return nil, ErrUnauthenticated
			}
			return v.localKey, nil
		}
		return v.key(ctx, kid)
	})
	if err != nil {
		return TokenClaims{}, err
	}
	// Authelia emits an scp array. RFC 9068 also defines a scope string.
	openID := slices.Contains(claims.Scopes, "openid") || slices.Contains(strings.Fields(claims.Scope), "openid")
	if strings.TrimSpace(claims.Subject) == "" || claims.ID == "" || claims.IssuedAt == nil ||
		claims.ClientID != v.clientID || !openID || claims.Actor != nil {
		return TokenClaims{}, errors.New("expected an OIDC user access token")
	}
	return claims, nil
}

func (v *TokenValidator) cachedKey(kid string) *rsa.PublicKey {
	v.mu.RLock()
	defer v.mu.RUnlock()
	if time.Now().Before(v.validUntil) {
		return v.keys[kid]
	}
	return nil
}

func (v *TokenValidator) key(ctx context.Context, kid string) (*rsa.PublicKey, error) {
	if key := v.cachedKey(kid); key != nil {
		return key, nil
	}
	v.refresh.Lock()
	defer v.refresh.Unlock()
	if key := v.cachedKey(kid); key != nil {
		return key, nil
	}
	now := time.Now()
	if now.Before(v.nextRefresh) {
		return nil, errors.New("signing key unavailable")
	}
	v.nextRefresh = now.Add(5 * time.Second)
	keys, err := v.fetchKeys(ctx)
	if err != nil {
		return nil, err
	}
	v.mu.Lock()
	v.keys = keys
	v.validUntil = time.Now().Add(5 * time.Minute)
	v.mu.Unlock()
	if key := keys[kid]; key != nil {
		return key, nil
	}
	return nil, errors.New("unknown signing key")
}

func (v *TokenValidator) fetchKeys(ctx context.Context) (map[string]*rsa.PublicKey, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, v.jwksURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := v.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("JWKS returned HTTP %d", resp.StatusCode)
	}
	var doc struct {
		Keys []struct {
			KID string `json:"kid"`
			KTY string `json:"kty"`
			Alg string `json:"alg"`
			Use string `json:"use"`
			N   string `json:"n"`
			E   string `json:"e"`
		} `json:"keys"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256<<10)).Decode(&doc); err != nil {
		return nil, err
	}
	keys := make(map[string]*rsa.PublicKey)
	for _, j := range doc.Keys {
		if j.KID == "" || j.KTY != "RSA" || (j.Alg != "" && j.Alg != "RS256") || (j.Use != "" && j.Use != "sig") {
			continue
		}
		n, nerr := base64.RawURLEncoding.DecodeString(j.N)
		e, eerr := base64.RawURLEncoding.DecodeString(j.E)
		modulus, exponent := new(big.Int).SetBytes(n), new(big.Int).SetBytes(e)
		if nerr != nil || eerr != nil || modulus.BitLen() < 2048 || modulus.BitLen() > 8192 ||
			exponent.BitLen() > 31 || exponent.Int64() < 3 || exponent.Bit(0) == 0 {
			continue
		}
		if keys[j.KID] != nil {
			return nil, errors.New("duplicate signing key ID")
		}
		keys[j.KID] = &rsa.PublicKey{N: modulus, E: int(exponent.Int64())}
	}
	return keys, nil
}

func serviceHTTPClient() *http.Client {
	return &http.Client{
		Timeout: 5 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

// NewLocalValidator pins the issuer's own public key without an HTTP round trip.
func NewLocalValidator(issuer, clientID, audience, kid string, key *rsa.PublicKey) (*TokenValidator, error) {
	if key == nil || key.Size() < 256 || kid == "" {
		return nil, errors.New("invalid session verification key")
	}
	v, err := NewTokenValidator(issuer, clientID, audience, "")
	if err != nil {
		return nil, err
	}
	v.localKey, v.localKID = key, kid
	return v, nil
}
