package common

import (
	"crypto/rand"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
)

var resourceSlug = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$`)

func ValidResourceSlug(value string) bool { return resourceSlug.MatchString(value) }

func UID() string {
	var id [16]byte
	_, _ = rand.Read(id[:])
	id[6] = (id[6] & 15) | 64
	id[8] = (id[8] & 63) | 128
	return fmt.Sprintf("%x-%x-%x-%x-%x", id[:4], id[4:6], id[6:8], id[8:10], id[10:])
}

func UTC() time.Time { return time.Now().UTC().Truncate(time.Microsecond) }

func Value[T any](p *T) T {
	if p != nil {
		return *p
	}
	var zero T
	return zero
}

func Wants(r *http.Request, name string) bool {
	return slices.Contains([]string{"true", "1", "yes", "on"}, strings.ToLower(r.URL.Query().Get(name)))
}
