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
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// TokenClaims contains the user and workspace attributes signed by Authentik.
type TokenClaims struct {
	jwt.RegisteredClaims
	Username      string   `json:"preferred_username"`
	Email         string   `json:"email"`
	EmailVerified bool     `json:"email_verified"`
	Name          string   `json:"name"`
	Groups        []string `json:"groups"`
	Scope         string   `json:"scope"`
	Authorized    string   `json:"azp"`
	AccessID      string   `json:"uid"`
	Actor         any      `json:"act"`
}

type TokenValidator struct {
	parser   *jwt.Parser
	audience string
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

// NewTokenValidator validates tokens from an Authentik application. An explicit
// JWKS URL allows a private backchannel while the public issuer stays exact.
func NewTokenValidator(issuer, audience, jwksURL string) (*TokenValidator, error) {
	if !validHTTPURL(issuer) || strings.TrimSpace(audience) == "" {
		return nil, errors.New("an Authentik issuer URL and client ID are required")
	}
	if jwksURL == "" {
		jwksURL = strings.TrimRight(issuer, "/") + "/jwks/"
	}
	if !validHTTPURL(jwksURL) {
		return nil, errors.New("invalid Authentik JWKS URL")
	}
	return &TokenValidator{
		audience: audience, jwksURL: jwksURL, client: serviceHTTPClient(),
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
		kid, _ := token.Header["kid"].(string)
		if kid == "" {
			return nil, errors.New("signing key ID is required")
		}
		return v.key(ctx, kid)
	})
	if err != nil {
		return TokenClaims{}, err
	}
	// Authentik adds uid, azp and scope to access tokens. ID tokens can share
	// the signature and audience, so validate the access-token claims as well.
	if strings.TrimSpace(claims.Subject) == "" || claims.AccessID == "" ||
		claims.Authorized != v.audience || !hasScope(claims.Scope, "openid") || claims.Actor != nil {
		return TokenClaims{}, errors.New("expected an Authentik user access token")
	}
	return claims, nil
}

func hasScope(scopes, wanted string) bool {
	for _, scope := range strings.Fields(scopes) {
		if scope == wanted {
			return true
		}
	}
	return false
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
