package mcpconnector

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
)

var reservedHeaders = []string{
	"connection", "content-length", "host", "keep-alive", "proxy-authenticate", "proxy-authorization",
	"te", "trailer", "trailers", "transfer-encoding", "upgrade", "x-platform-identity", "x-user-id",
}

var headerToken = regexp.MustCompile("^[a-zA-Z0-9!#$%&'*+.^_`|~-]+$")

func validHeaderValue(v string) bool {
	for _, c := range v {
		if c < 32 || c == 127 {
			return false
		}
	}
	return true
}

var blockedNetworks = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("64:ff9b::/96"),
	netip.MustParsePrefix("64:ff9b:1::/48"),
	netip.MustParsePrefix("2001::/32"),
	netip.MustParsePrefix("2002::/16"),
}

func forbiddenIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() {
		return true
	}
	for _, rangeIP := range blockedNetworks {
		if rangeIP.Contains(ip) {
			return true
		}
	}
	return false
}

type outboundPolicy struct {
	trusted []string
}

func (c *ConnectorConfig) resolveTarget(ctx context.Context, raw string) (*url.URL, error) {
	if c.Gateway != nil {
		// The gateway resolves and pins each upstream independently as it connects.
		return c.policy.target(raw)
	}
	return c.policy.check(ctx, raw)
}

func (p outboundPolicy) trustedHost(host string) bool {
	return slices.Contains(p.trusted, strings.ToLower(strings.TrimSuffix(host, ".")))
}

func (p outboundPolicy) parse(raw string) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if err != nil || len(raw) > 500 || u.Hostname() == "" || u.User != nil || u.Fragment != "" ||
		(u.Scheme != "http" && u.Scheme != "https") || strings.Contains(u.Hostname(), "%") {
		return nil, httpapi.Invalid("Connector URL is invalid")
	}
	u.Host = strings.ToLower(u.Host)
	return u, nil
}

func (p outboundPolicy) resolve(ctx context.Context, host string) ([]netip.Addr, error) {
	addrs, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return nil, err
	}
	for _, ip := range addrs {
		if forbiddenIP(ip) {
			return nil, httpapi.Invalid("Connector host resolves to a non-public address")
		}
	}
	return addrs, nil
}

func (p outboundPolicy) target(raw string) (*url.URL, error) {
	u, err := p.parse(raw)
	if err != nil {
		return nil, err
	}
	host := u.Hostname()
	if !p.trustedHost(host) {
		if u.Scheme != "https" {
			return nil, httpapi.Invalid("External connectors require HTTPS")
		}
		if strings.EqualFold(strings.TrimSuffix(host, "."), "localhost") {
			return nil, httpapi.Invalid("Connector host is not public")
		}
	}
	u.Path = strings.TrimRight(u.Path, "/")
	u.RawPath = strings.TrimRight(u.RawPath, "/")
	return u, nil
}

func (p outboundPolicy) check(ctx context.Context, raw string) (*url.URL, error) {
	u, err := p.target(raw)
	if err != nil {
		return nil, err
	}
	host := u.Hostname()
	if !p.trustedHost(host) {
		check, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		if _, err := p.resolve(check, host); err != nil {
			var dns *net.DNSError
			if !errors.As(err, &dns) {
				return nil, err
			}
		}
	}
	return u, nil
}

type mcpRoundTripper struct {
	base    http.RoundTripper
	origin  string
	name    string
	secret  string
	builtin bool
	policy  outboundPolicy
}

func (t mcpRoundTripper) RoundTrip(r *http.Request) (*http.Response, error) {
	u, err := t.policy.parse(r.URL.String())
	if err != nil {
		return nil, err
	}
	if !t.builtin && u.Scheme != "https" && !t.policy.trustedHost(u.Hostname()) {
		return nil, httpapi.Invalid("External connectors require HTTPS")
	}
	if t.origin != "" && t.origin != origin(u) {
		return nil, errors.New("MCP transport attempted to change origin")
	}
	if t.name != "" {
		r = r.Clone(r.Context())
		r.Header.Set(t.name, t.secret)
	}
	res, err := t.base.RoundTrip(r)
	if err == nil {
		res.Body = struct {
			io.Reader
			io.Closer
		}{io.LimitReader(res.Body, 4<<20), res.Body}
	}
	return res, err
}

func origin(u *url.URL) string { return u.Scheme + "://" + strings.ToLower(u.Host) }

func (p outboundPolicy) client(target *url.URL, name, secret string, builtin bool) *http.Client {
	dialer := &net.Dialer{Timeout: 5 * time.Second}
	transport := &http.Transport{TLSHandshakeTimeout: 5 * time.Second, DisableKeepAlives: true}
	transport.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		if builtin || p.trustedHost(host) {
			return dialer.DialContext(ctx, network, addr)
		}
		ips, err := p.resolve(ctx, host)
		if err != nil {
			return nil, err
		}
		for _, ip := range ips {
			conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
			if err == nil {
				return conn, nil
			}
		}
		return nil, errors.New("Could not connect to connector host")
	}
	var allowedOrigin string
	if target != nil {
		allowedOrigin = origin(target)
	}
	return &http.Client{
		Transport:     mcpRoundTripper{transport, allowedOrigin, name, secret, builtin, p},
		Timeout:       15 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}
