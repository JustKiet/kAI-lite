package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

const desktopOrigins = "http://localhost:1420,tauri://localhost,http://tauri.localhost"

func env(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func integer(name, fallback string, limit int) (int, error) {
	n, err := strconv.Atoi(env(name, fallback))
	if err != nil || n < 1 || n > limit {
		return 0, fmt.Errorf("%s must be between 1 and %d", name, limit)
	}
	return n, nil
}

func duration(name, fallback string) (time.Duration, error) {
	n, err := strconv.ParseFloat(env(name, fallback), 64)
	if err != nil || math.IsNaN(n) || n < 0.001 || n > math.MaxInt32 {
		return 0, fmt.Errorf("%s must be between 0.001 and %d seconds", name, math.MaxInt32)
	}
	return time.Duration(n * float64(time.Second)), nil
}

func boolean(name, fallback string) (bool, error) {
	value, err := strconv.ParseBool(env(name, fallback))
	if err != nil {
		return false, fmt.Errorf("%s must be true or false", name)
	}
	return value, nil
}

func origins() ([]string, error) {
	raw := strings.TrimSpace(env("CORS_ALLOW_ORIGINS", desktopOrigins))
	if strings.HasPrefix(raw, "[") {
		var list []string
		if err := json.Unmarshal([]byte(raw), &list); err != nil {
			return nil, errors.New("CORS_ALLOW_ORIGINS must be a comma-separated list or JSON array")
		}
		return list, nil
	}
	var list []string
	for origin := range strings.SplitSeq(raw, ",") {
		if origin = strings.TrimSpace(origin); origin != "" {
			list = append(list, origin)
		}
	}
	return list, nil
}

func amqpURL() string {
	if address := os.Getenv("CHAT_AMQP_URL"); address != "" {
		return address
	}
	address := url.URL{
		Scheme: "amqp",
		Host:   net.JoinHostPort(env("QUEUE_HOST", "localhost"), env("QUEUE_PORT", "5672")),
		User:   url.UserPassword(env("QUEUE_USER", "guest"), env("QUEUE_PASSWORD", "guest")),
		Path:   "/" + env("QUEUE_VHOST", "/"),
	}
	return address.String()
}
