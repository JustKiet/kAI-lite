package calendar

import (
	"fmt"
	"strings"
	"time"

	"golang.org/x/text/unicode/norm"
)

const isoFormat = "2006-01-02T15:04:05.999999999-07:00"

func cleanText(value string, max int) string {
	cleaned := strings.Map(func(r rune) rune {
		if r == 127 || r < 32 && r != '\t' && r != '\n' && r != '\r' {
			return -1
		}
		return r
	}, value)
	chars := []rune(strings.TrimSpace(norm.NFC.String(cleaned)))
	return string(chars[:min(max, len(chars))])
}

func cleanField(value *string, max int, field string) (*string, error) {
	if value == nil {
		return nil, nil
	}
	cleaned := cleanText(*value, max)
	if cleaned != "" {
		return &cleaned, nil
	}
	if strings.TrimSpace(*value) != "" {
		return nil, invalid(field + " contains only control characters after sanitization")
	}
	return nil, nil
}

func parseTime(value, field string) (time.Time, error) {
	value = strings.TrimSpace(value)
	value = strings.Replace(value, " ", "T", 1)
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04:05Z0700", "2006-01-02T15:04Z07:00", "2006-01-02T15:04:05", "2006-01-02T15:04", time.DateOnly} {
		if parsed, err := time.Parse(layout, value); err == nil && parsed.Year() >= 1 {
			return parsed.Truncate(time.Microsecond), nil
		}
	}
	return time.Time{}, invalid(field + " is not a valid ISO 8601 datetime")
}

func optionalTime(value *string, field string) (*time.Time, error) {
	if value == nil {
		return nil, nil
	}
	parsed, err := parseTime(*value, field)
	return &parsed, err
}

func readZone(value string) (*time.Location, error) {
	if value == "" {
		return time.UTC, nil
	}
	if value == "Local" || len(value) > 50 {
		return nil, fmt.Errorf("unknown timezone %q", value)
	}
	return time.LoadLocation(value)
}

func zone(value, fallback, field string) (string, error) {
	if value == "" {
		return fallback, nil
	}
	if _, err := readZone(value); err != nil {
		return "", invalid(field + " is not a valid IANA timezone")
	}
	return value, nil
}

func timeValue(value *time.Time) *string {
	if value == nil {
		return nil
	}
	v := value.UTC().Format(isoFormat)
	return &v
}

func choose[T any](value *T, fallback T) T {
	if value != nil {
		return *value
	}
	return fallback
}

func records[T, R any](items []T, convert func(T) R) []R {
	result := make([]R, 0, len(items))
	for _, item := range items {
		result = append(result, convert(item))
	}
	return result
}
