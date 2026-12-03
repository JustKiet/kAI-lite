package platformauth

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
)

const IdentityHeader = "X-Platform-Identity"
const serviceDomain = "platform-identity.v1."

type ServiceClaims struct {
	Service   string  `json:"svc"`
	UserID    *string `json:"sub"`
	IssuedAt  int64   `json:"iat"`
	ExpiresAt int64   `json:"exp"`
}

type ServiceIdentity struct {
	key     []byte
	service string
}

func NewServiceIdentity(service, key string) (*ServiceIdentity, error) {
	if strings.TrimSpace(service) == "" || len(key) < 32 {
		return nil, errors.New("service name and a signing key of at least 32 bytes are required")
	}
	return &ServiceIdentity{key: []byte(key), service: service}, nil
}

func (s *ServiceIdentity) Mint(userID string) string {
	now := time.Now()
	claims := ServiceClaims{Service: s.service, IssuedAt: now.Unix(), ExpiresAt: now.Add(5 * time.Minute).Unix()}
	if userID != "" {
		claims.UserID = &userID
	}
	payload, _ := json.Marshal(claims)
	return base64.RawURLEncoding.EncodeToString(payload) + "." + base64.RawURLEncoding.EncodeToString(s.sign(payload))
}

func (s *ServiceIdentity) Verify(raw string) (ServiceClaims, error) {
	invalid := errors.New("invalid service identity")
	if len(raw) > 4096 {
		return ServiceClaims{}, invalid
	}
	body, sig, ok := strings.Cut(raw, ".")
	if !ok {
		return ServiceClaims{}, invalid
	}
	payload, err := base64.RawURLEncoding.DecodeString(body)
	signature, sigErr := base64.RawURLEncoding.DecodeString(sig)
	if err != nil || sigErr != nil || !hmac.Equal(signature, s.sign(payload)) {
		return ServiceClaims{}, invalid
	}
	var claims ServiceClaims
	if json.Unmarshal(payload, &claims) != nil || claims.ExpiresAt <= time.Now().Unix() ||
		strings.TrimSpace(claims.Service) == "" || (claims.UserID != nil && strings.TrimSpace(*claims.UserID) == "") {
		return ServiceClaims{}, invalid
	}
	return claims, nil
}

func (s *ServiceIdentity) sign(payload []byte) []byte {
	mac := hmac.New(sha256.New, s.key)
	mac.Write([]byte(serviceDomain))
	mac.Write(payload)
	return mac.Sum(nil)
}

// Transport returns an HTTP transport that signs each request for userID.
func (s *ServiceIdentity) Transport(userID string, base http.RoundTripper) http.RoundTripper {
	if base == nil {
		base = http.DefaultTransport
	}
	return serviceTransport{signer: s, userID: userID, base: base}
}

type serviceTransport struct {
	signer *ServiceIdentity
	userID string
	base   http.RoundTripper
}

func (t serviceTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.Response != nil {
		return nil, errors.New("service identity transport does not follow redirects")
	}
	request := r.Clone(r.Context())
	if request.Header == nil {
		request.Header = make(http.Header)
	}
	request.Header.Set(IdentityHeader, t.signer.Mint(t.userID))
	return t.base.RoundTrip(request)
}
