package platformauth

import (
	"context"
	"errors"
	"strings"

	"github.com/golang-jwt/jwt/v5"
)

const GoogleIssuer = "https://accounts.google.com"

type GoogleIdentity struct {
	jwt.RegisteredClaims
	Nonce           string `json:"nonce"`
	Email           string `json:"email"`
	Verified        bool   `json:"email_verified"`
	Name            string `json:"name"`
	HostedDomain    string `json:"hd"`
	AuthorizedParty string `json:"azp"`
}

// GoogleValidator only accepts ID tokens at the exchange boundary.
type GoogleValidator struct{ keys *TokenValidator }

func NewGoogleValidator(clientID string) (*GoogleValidator, error) {
	if strings.TrimSpace(clientID) == "" {
		return nil, errors.New("GOOGLE_CLIENT_ID is required")
	}
	return &GoogleValidator{&TokenValidator{
		clientID: clientID, client: serviceHTTPClient(), jwksURL: "https://www.googleapis.com/oauth2/v3/certs",
		parser: jwt.NewParser(jwt.WithValidMethods([]string{"RS256"}), jwt.WithAudience(clientID), jwt.WithExpirationRequired(), jwt.WithIssuedAt()),
	}}, nil
}

func (v *GoogleValidator) Validate(ctx context.Context, raw string) (GoogleIdentity, error) {
	var id GoogleIdentity
	if len(raw) > 16<<10 {
		return GoogleIdentity{}, ErrUnauthenticated
	}
	_, err := v.keys.parser.ParseWithClaims(raw, &id, func(t *jwt.Token) (any, error) {
		kid, _ := t.Header["kid"].(string)
		if typ, present := t.Header["typ"]; kid == "" || (present && typ != "JWT") {
			return nil, ErrUnauthenticated
		}
		return v.keys.key(ctx, kid)
	})
	if err != nil || (id.Issuer != GoogleIssuer && id.Issuer != "accounts.google.com") ||
		len(id.Audience) != 1 || (id.AuthorizedParty != "" && id.AuthorizedParty != v.keys.clientID) ||
		id.IssuedAt == nil || id.Subject == "" || strings.TrimSpace(id.Subject) != id.Subject ||
		!id.Verified || strings.TrimSpace(id.Email) == "" {
		return GoogleIdentity{}, ErrUnauthenticated
	}
	id.Issuer = GoogleIssuer
	return id, nil
}
