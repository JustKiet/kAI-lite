package main

import "testing"

func TestSettings(t *testing.T) {
	for _, bad := range []string{"", "null", "{}", `{"A":1}`, `{"A":" "}`, `{"A":"x","PATH":"/tmp"}`, `{"A":"x","B":"\u0000"}`} {
		if _, err := settings([]byte(bad), "A", "B"); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
	fields, err := settings([]byte(`{"A":"$dollar=literal","B":"other"}`), "A", "B")
	if err != nil || fields["A"] != "$dollar=literal" {
		t.Fatal("literal value changed")
	}
}
