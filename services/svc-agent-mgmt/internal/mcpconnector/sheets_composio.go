package mcpconnector

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
)

const composioReadURL = "https://backend.composio.dev/api/v3/tools/execute/GOOGLESHEETS_VALUES_GET"

// Only validated arguments and the short-lived access token leave kAI.
// A Composio 401 concerns the project key. Never rotate Google tokens for it.
func (g *Sheets) composioValues(ctx context.Context, target sheetTarget, token string) ([][]string, error) {
	if g.composioKey == "" || token == "" || !validArea(target.Area) {
		return nil, providerFailure
	}
	payload, err := json.Marshal(map[string]any{
		"arguments": map[string]string{
			"spreadsheet_id":      target.ID,
			"range":               target.a1(),
			"value_render_option": "FORMATTED_VALUE",
		},
		"custom_auth_params": map[string]any{"parameters": []map[string]string{
			{"name": "Authorization", "in": "header", "value": "Bearer " + token},
		}},
	})
	if err != nil {
		return nil, providerFailure
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, composioReadURL, bytes.NewReader(payload))
	if err != nil {
		return nil, providerFailure
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-api-key", g.composioKey)
	resp, err := g.client.Do(req)
	if err != nil {
		return nil, providerFailure
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, providerFailure
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 32769))
	var result struct {
		Successful bool            `json:"successful"`
		Data       json.RawMessage `json:"data"`
	}
	if err != nil || len(body) > 32768 || json.Unmarshal(body, &result) != nil || !result.Successful {
		return nil, providerFailure
	}
	// The toolkit may encode its Google ValueRange as a JSON string.
	data := result.Data
	if len(data) > 0 && data[0] == '"' {
		var encoded string
		if json.Unmarshal(data, &encoded) != nil {
			return nil, providerFailure
		}
		data = []byte(encoded)
	}
	var cells struct {
		Values [][]string `json:"values"`
		Range  string     `json:"range"`
	}
	if json.Unmarshal(data, &cells) != nil || (cells.Values == nil && cells.Range == "") {
		return nil, providerFailure
	}
	if cells.Values == nil {
		return [][]string{}, nil
	}
	return cells.Values, nil
}
