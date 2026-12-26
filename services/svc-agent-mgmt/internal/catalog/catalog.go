package catalog

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
)

type Model struct {
	ID                 string   `json:"id"`
	Provider           string   `json:"provider"`
	DisplayName        string   `json:"display_name"`
	Description        *string  `json:"description"`
	ContextWindow      int      `json:"context_window"`
	MaxOutputTokens    int      `json:"max_output_tokens"`
	Vision             bool     `json:"supports_vision"`
	Tools              bool     `json:"supports_tool_use"`
	Temperature        bool     `json:"supports_temperature"`
	DefaultTemperature float64  `json:"default_temperature"`
	TemperatureMin     float64  `json:"temperature_min"`
	TemperatureMax     float64  `json:"temperature_max"`
	SupportsEffort     bool     `json:"supports_reasoning_effort"`
	Efforts            []string `json:"reasoning_effort_levels"`
	DefaultEffort      *string  `json:"default_reasoning_effort"`
	Status             string   `json:"status"`
}

type Catalog struct {
	mu        sync.RWMutex
	models    []Model
	defaultID string
}

func NewCatalog(defaultID string) *Catalog {
	return &Catalog{models: []Model{}, defaultID: defaultID}
}

var effortLevels = []string{"none", "low", "medium", "high", "xhigh", "max"}

func ValidEffort(e string) bool { return slices.Contains(effortLevels, e) }

func (c *Catalog) Validate(id string, checkName bool, effort *string) error {
	if effort != nil && !ValidEffort(*effort) {
		return httpapi.Invalid("Unknown reasoning_effort")
	}
	c.mu.RLock()
	defer c.mu.RUnlock()
	if len(c.models) == 0 {
		return nil
	}
	for _, m := range c.models {
		if m.ID == id {
			if effort != nil && !slices.Contains(m.Efforts, *effort) {
				return httpapi.Bad("The selected model does not support this reasoning_effort")
			}
			return nil
		}
	}
	if checkName {
		return httpapi.Invalid("Unknown model_name. Call GET /models for the catalog.")
	}
	return nil
}

func (c *Catalog) Serve(w http.ResponseWriter, _ *http.Request) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	var defaultID *string
	if len(c.models) > 0 {
		defaultID = &c.models[0].ID
		for _, m := range c.models {
			if m.ID == c.defaultID {
				defaultID = &c.defaultID
				break
			}
		}
	}
	httpapi.Respond(w, 200, map[string]any{"models": c.models, "default_model_id": defaultID})
}

func parseModel(name string, info map[string]json.RawMessage) (Model, bool, bool) {
	var curated, isDefault bool
	_ = json.Unmarshal(info["agensus_curated"], &curated)
	_ = json.Unmarshal(info["agensus_is_default"], &isDefault)
	if !curated || name == "" {
		return Model{}, false, false
	}
	fields := make(map[string]json.RawMessage)
	for key, raw := range info {
		if field, ok := strings.CutPrefix(key, "agensus_"); ok {
			fields[field] = raw
		}
	}
	rawLevels := fields["reasoning_effort_levels"]
	delete(fields, "reasoning_effort_levels")
	data, err := json.Marshal(fields)
	m := Model{Tools: true, Temperature: true, DefaultTemperature: 0.7, TemperatureMax: 2, Status: "active", Efforts: []string{}}
	if err != nil || json.Unmarshal(data, &m) != nil || m.Provider == "" || m.DisplayName == "" || m.ContextWindow <= 0 || m.MaxOutputTokens <= 0 {
		return Model{}, false, false
	}
	m.ID = name
	if !m.SupportsEffort {
		m.DefaultEffort = nil
		return m, isDefault, true
	}
	var list []string
	if json.Unmarshal(rawLevels, &list) != nil {
		var levels string
		if json.Unmarshal(rawLevels, &levels) == nil {
			list = strings.Split(levels, ",")
		}
	}
	for i := range list {
		list[i] = strings.ToLower(strings.TrimSpace(list[i]))
	}
	for _, level := range effortLevels {
		if slices.Contains(list, level) {
			m.Efforts = append(m.Efforts, level)
		}
	}
	if len(m.Efforts) == 0 || (m.DefaultEffort != nil && !slices.Contains(m.Efforts, *m.DefaultEffort)) {
		return Model{}, false, false
	}
	if m.DefaultEffort == nil {
		pick := m.Efforts[(len(m.Efforts)-1)/2]
		if slices.Contains(m.Efforts, "medium") {
			pick = "medium"
		}
		m.DefaultEffort = &pick
	}
	return m, isDefault, true
}

func (c *Catalog) refresh(ctx context.Context, client *http.Client, endpoint, key string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(endpoint, "/")+"/v1/model/info", nil)
	if err != nil {
		return err
	}
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("model catalog HTTP status %d", res.StatusCode)
	}
	return c.load(res.Body)
}

// LoadFile reads a catalog in the shape of LiteLLM's /v1/model/info response,
// for providers such as OpenAI that do not serve curated model metadata.
func (c *Catalog) LoadFile(path string) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	if err := c.load(file); err != nil {
		return err
	}
	c.mu.RLock()
	defer c.mu.RUnlock()
	if len(c.models) == 0 {
		return fmt.Errorf("%s has no curated models", path)
	}
	return nil
}

func (c *Catalog) load(body io.Reader) error {
	var payload struct {
		Data []struct {
			Name string                     `json:"model_name"`
			Info map[string]json.RawMessage `json:"model_info"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(body, 8<<20)).Decode(&payload); err != nil {
		return err
	}
	models := []Model{}
	defaultID := ""
	for _, entry := range payload.Data {
		if m, preferred, ok := parseModel(entry.Name, entry.Info); ok {
			models = append(models, m)
			if preferred {
				defaultID = m.ID
			}
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.models = models
	if defaultID != "" {
		c.defaultID = defaultID
	}
	return nil
}

func (c *Catalog) Run(ctx context.Context, endpoint, key string, interval time.Duration, log *slog.Logger) {
	if endpoint == "" {
		return
	}
	client := &http.Client{Timeout: 10 * time.Second}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		if err := c.refresh(ctx, client, endpoint, key); err != nil && ctx.Err() == nil {
			log.Warn("LiteLLM catalog refresh failed")
		}
		select {
		case <-ticker.C:
		case <-ctx.Done():
			return
		}
	}
}
