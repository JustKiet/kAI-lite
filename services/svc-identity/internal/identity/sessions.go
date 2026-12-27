package identity

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math/big"
	"net/http"
	"strings"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/golang-jwt/jwt/v5"
)

type SessionConfig struct {
	Issuer, ClientID, Audience, JWKS              string
	GoogleClientID, PrivateKey, Links, LegacyJWKS string
}

type Sessions struct {
	issuer, clientID, audience, kid string
	key                             *rsa.PrivateKey
	jwks                            object
	google                          func(context.Context, string) (auth.GoogleIdentity, error)
	links                           map[string]string
	legacy                          *auth.TokenValidator
}

func ConfigureSessions(c SessionConfig) (*auth.TokenValidator, *Sessions, error) {
	if c.GoogleClientID == "" && c.PrivateKey == "" && c.Links == "" && c.LegacyJWKS == "" {
		v, err := auth.NewTokenValidator(c.Issuer, c.ClientID, c.Audience, c.JWKS)
		return v, nil, err
	}
	google, err := auth.NewGoogleValidator(c.GoogleClientID)
	if err != nil {
		return nil, nil, err
	}
	key, err := jwt.ParseRSAPrivateKeyFromPEM([]byte(c.PrivateKey))
	if err != nil || key.N.BitLen() < 2048 || key.N.BitLen() > 8192 || key.Validate() != nil {
		return nil, nil, errors.New("KAI_SESSION_PRIVATE_KEY requires a 2048-8192 bit RSA private key PEM")
	}
	enc := base64.RawURLEncoding.EncodeToString
	fingerprint := sha256.Sum256(x509.MarshalPKCS1PublicKey(&key.PublicKey))
	kid := enc(fingerprint[:])
	v, err := auth.NewLocalValidator(c.Issuer, c.ClientID, c.Audience, kid, &key.PublicKey)
	if err != nil {
		return nil, nil, err
	}
	s := &Sessions{issuer: c.Issuer, clientID: c.ClientID, audience: c.Audience, kid: kid, key: key, google: google.Validate,
		jwks: object{"keys": []object{{"kty": "RSA", "use": "sig", "alg": "RS256", "kid": kid, "n": enc(key.N.Bytes()), "e": enc(big.NewInt(int64(key.E)).Bytes())}}}}
	if c.Links != "" {
		// Decode entries individually so duplicate subjects cannot silently
		// override an operator's account mapping.
		dec := json.NewDecoder(strings.NewReader(c.Links))
		if tok, err := dec.Token(); !json.Valid([]byte(c.Links)) || err != nil || tok != json.Delim('{') {
			return nil, nil, errors.New("GOOGLE_USER_LINKS must map Google subjects to user IDs")
		}
		s.links = make(map[string]string)
		seen := map[string]bool{}
		for dec.More() {
			tok, err := dec.Token()
			sub, ok := tok.(string)
			var id string
			if err != nil || !ok || dec.Decode(&id) != nil ||
				sub == "" || strings.TrimSpace(sub) != sub || s.links[sub] != "" ||
				id == "" || strings.TrimSpace(id) != id || seen[id] {
				return nil, nil, errors.New("invalid or conflicting GOOGLE_USER_LINKS")
			}
			s.links[sub], seen[id] = id, true
		}
	}
	if c.LegacyJWKS != "" {
		s.legacy, err = auth.NewTokenValidator(c.Issuer, c.ClientID, c.Audience, c.LegacyJWKS)
		if err != nil {
			return nil, nil, err
		}
	}
	return v, s, nil
}

const accessTTL = 15 * time.Minute

func (s *Sessions) access(p auth.PrincipalRecord) (string, error) {
	now := time.Now()
	claims := auth.TokenClaims{RegisteredClaims: jwt.RegisteredClaims{
		Issuer: s.issuer, Audience: jwt.ClaimStrings{s.audience}, Subject: *p.Subject, ID: newID(),
		IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(accessTTL)),
	}, ClientID: s.clientID, Scope: "openid", Username: *p.Username}
	if p.Email != nil {
		claims.Email = *p.Email
	}
	token := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	token.Header["kid"], token.Header["typ"] = s.kid, "at+jwt"
	return token.SignedString(s.key)
}

func (s *server) issue(ctx context.Context, tx *transaction, userID string, expiry time.Time) (response, error) {
	p, err := (principalResolver{tx}).ByUserID(ctx, userID)
	if err != nil {
		return response{}, err
	}
	access, err := s.config.Sessions.access(p)
	if err != nil {
		return response{}, err
	}
	var secret [32]byte
	rand.Read(secret[:])
	hash := sha256.Sum256(secret[:])
	if _, err = tx.ExecContext(ctx, `INSERT INTO refresh_sessions(digest,user_id,expires_at) VALUES($1,$2,$3)`, hash[:], userID, expiry); err != nil {
		return response{}, err
	}
	return ok(object{"access_token": access, "refresh_token": base64.RawURLEncoding.EncodeToString(secret[:]), "expires_in": int(accessTTL.Seconds())}), tx.Commit()
}

func refreshDigest(r *http.Request) ([32]byte, error) {
	var req struct {
		Token string `json:"refresh_token"`
	}
	if err := decode(r, &req, true); err != nil {
		return [32]byte{}, err
	}
	secret, err := base64.RawURLEncoding.Strict().DecodeString(req.Token)
	if err != nil || len(secret) != 32 || len(req.Token) != 43 {
		return [32]byte{}, auth.ErrUnauthenticated
	}
	return sha256.Sum256(secret), nil
}

func (s *server) logout(r *http.Request) (response, error) {
	hash, err := refreshDigest(r)
	if err != nil {
		return response{}, err
	}
	_, err = s.db.ExecContext(r.Context(), "DELETE FROM refresh_sessions WHERE digest=$1", hash[:])
	return noContent(), err
}

func (s *server) refresh(r *http.Request) (response, error) {
	hash, err := refreshDigest(r)
	if err != nil {
		return response{}, err
	}
	ctx := r.Context()
	tx, err := s.membershipTx(ctx)
	if err != nil {
		return response{}, err
	}
	defer tx.Rollback()

	var id string
	var expiry time.Time
	err = tx.QueryRowContext(ctx, `DELETE FROM refresh_sessions WHERE digest=$1 AND expires_at>now() RETURNING user_id,expires_at`, hash[:]).Scan(&id, &expiry)
	if errors.Is(err, sql.ErrNoRows) {
		return response{}, auth.ErrUnauthenticated
	}
	if err != nil {
		return response{}, err
	}
	return s.issue(ctx, tx, id, expiry)
}
