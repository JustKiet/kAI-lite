package mcpconnector

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type exaSource struct {
	Title   string `json:"title"`
	URL     string `json:"url"`
	Content string `json:"content"`
}

type exaResult struct {
	Message string      `json:"message"`
	Sources []exaSource `json:"sources"`
}

func (s *Service) exaHandler() http.Handler {
	server := mcp.NewServer(&mcp.Implementation{Name: "Web Search (EXA)", Version: "1"}, nil)
	type search struct {
		Query string `json:"query" jsonschema:"The search query string"`
	}
	client := &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	mcp.AddTool(server, &mcp.Tool{Name: "exa_web_search", Description: "Search the web using EXA and return summaries with source URLs."},
		func(ctx context.Context, _ *mcp.CallToolRequest, input search) (*mcp.CallToolResult, exaResult, error) {
			result, err := searchExa(ctx, client, s.cfg.Connectors.ExaKey, input.Query)
			return nil, result, err
		})
	return mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
}

func searchExa(ctx context.Context, client *http.Client, key, query string) (exaResult, error) {
	result := exaResult{Sources: []exaSource{}}
	if strings.TrimSpace(query) == "" {
		result.Message = "Empty query provided."
		return result, nil
	}
	data, err := json.Marshal(map[string]any{"query": query, "type": "auto", "contents": map[string]any{"summary": true, "maxAgeHours": 2}})
	if err != nil {
		return result, err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.exa.ai/search", bytes.NewReader(data))
	if err != nil {
		return result, err
	}
	request.Header.Set("x-api-key", key)
	request.Header.Set("Content-Type", "application/json")
	res, err := client.Do(request)
	if err != nil {
		return result, errors.New("EXA search could not be reached")
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return result, fmt.Errorf("EXA search returned HTTP %d", res.StatusCode)
	}
	var payload struct {
		Results []struct{ Title, URL, Summary string }
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&payload); err != nil {
		return result, errors.New("EXA search returned an invalid response")
	}
	if len(payload.Results) == 0 {
		result.Message = "No results found for the query."
		return result, nil
	}
	var message strings.Builder
	message.WriteString("Summaries:\n\n")
	for _, item := range payload.Results {
		title := item.Title
		if title == "" {
			title = "No Title"
		}
		fmt.Fprintf(&message, "---\nTitle: %s\nURL: %s\nContent: %s\n---\n\n", title, item.URL, item.Summary)
		preview := []rune(item.Summary)
		if len(preview) > 100 {
			preview = preview[:100]
		}
		result.Sources = append(result.Sources, exaSource{title, item.URL, string(preview)})
	}
	result.Message = message.String()
	return result, nil
}
