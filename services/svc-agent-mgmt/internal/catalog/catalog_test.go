package catalog

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestLoadFileServesTheOpenAICatalog(t *testing.T) {
	c := NewCatalog("missing")
	if err := c.LoadFile(filepath.Join("..", "..", "..", "..", "infra", "models", "openai.json")); err != nil {
		t.Fatal(err)
	}
	recorder := httptest.NewRecorder()
	c.Serve(recorder, nil)
	var body struct {
		Models  []Model `json:"models"`
		Default *string `json:"default_model_id"`
	}
	if err := json.NewDecoder(recorder.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body.Default == nil || *body.Default != "gpt-4o-mini" {
		t.Fatalf("default model = %v", body.Default)
	}
	if len(body.Models) != 4 {
		t.Fatalf("got %d models", len(body.Models))
	}
	for _, m := range body.Models {
		if m.Provider != "openai" || (m.SupportsEffort && m.Temperature) {
			t.Fatalf("model %s has inconsistent metadata", m.ID)
		}
	}
	if err := c.Validate("gpt-5.6-luna", true, ptr("max")); err != nil {
		t.Fatalf("max effort rejected: %v", err)
	}
	if err := c.Validate("gpt-4o-mini", true, ptr("high")); err == nil {
		t.Fatal("effort accepted for a model without reasoning")
	}
}

func TestLoadFileRejectsACatalogWithoutCuratedModels(t *testing.T) {
	path := filepath.Join(t.TempDir(), "models.json")
	if err := os.WriteFile(path, []byte(`{"data":[{"model_name":"m","model_info":{}}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := NewCatalog("m").LoadFile(path); err == nil {
		t.Fatal("expected an error")
	}
}

func ptr(s string) *string { return &s }
