package app

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

func (a *Application) resume(c *gin.Context) {
	run, ok := a.ownsRun(c)
	if !ok {
		return
	}
	cursor := c.DefaultQuery("from_id", "0")
	if !validCursor(cursor) {
		invalid(c, "query", "from_id", "Expected a Redis stream entry ID")
		return
	}
	openStream(c)
	a.relay(c, run, cursor)
}

func validCursor(cursor string) bool {
	ms, seq, compound := strings.Cut(cursor, "-")
	_, err := strconv.ParseUint(ms, 10, 64)
	if err != nil {
		return false
	}
	if compound {
		_, err = strconv.ParseUint(seq, 10, 64)
	}
	return err == nil
}

func openStream(c *gin.Context) {
	c.Header("Content-Type", "text/event-stream")
	c.Header("Cache-Control", "no-cache")
	c.Header("X-Accel-Buffering", "no")
	c.Status(http.StatusOK)
}

func writeSSE(c *gin.Context, frame string) bool {
	if c.Request.Context().Err() != nil {
		return false
	}
	// Gin's writer exposes Flusher, but the underlying writer owns deadlines.
	var writer http.ResponseWriter = c.Writer
	if underlying, ok := writer.(interface{ Unwrap() http.ResponseWriter }); ok {
		writer = underlying.Unwrap()
	}
	control := http.NewResponseController(writer)
	_ = control.SetWriteDeadline(time.Now().Add(10 * time.Second))
	defer func() { _ = control.SetWriteDeadline(time.Time{}) }()
	if _, err := c.Writer.WriteString(frame); err != nil {
		return false
	}
	return control.Flush() == nil
}

func writeFrame(c *gin.Context, id, data string) bool {
	var frame strings.Builder
	if id != "" {
		fmt.Fprintf(&frame, "id: %s\n", id)
	}
	// SSE's data field spans one or more lines. Preserve JSON across lines.
	data = strings.ReplaceAll(data, "\r\n", "\n")
	data = strings.ReplaceAll(data, "\r", "\n")
	for line := range strings.SplitSeq(data, "\n") {
		fmt.Fprintf(&frame, "data: %s\n", line)
	}
	frame.WriteByte('\n')
	return writeSSE(c, frame.String())
}

func terminal(raw string) bool {
	var event struct {
		Type string `json:"type"`
	}
	return json.Unmarshal([]byte(raw), &event) == nil && (event.Type == "COMPLETED" || event.Type == "ERROR")
}

func (a *Application) relay(c *gin.Context, run, cursor string) {
	parent := c.Request.Context()
	ctx, cancel := context.WithTimeout(parent, a.RelayLimit)
	defer cancel()
	// Flush headers promptly even when the Worker has yet to emit an event.
	if !writeSSE(c, ": connected\n\n") {
		return
	}
	lastWrite := time.Now()
	readFailed := false
	for ctx.Err() == nil {
		entries, err := a.Events.Read(ctx, run, cursor, a.Poll, a.Batch)
		if err != nil {
			if ctx.Err() != nil {
				break
			}
			if !readFailed {
				a.Logger.Warn("could not read run stream", "run_id", run, "error", err)
			}
			readFailed = true
			// Keep the relay open and retry from the last delivered cursor.
			select {
			case <-time.After(time.Second):
			case <-ctx.Done():
			}
		} else {
			readFailed = false
		}
		for _, entry := range entries {
			cursor = entry.ID
			if entry.Data == "" {
				continue
			}
			if !writeFrame(c, entry.ID, entry.Data) {
				return
			}
			lastWrite = time.Now()
			if terminal(entry.Data) {
				writeFrame(c, "", "[DONE]")
				return
			}
		}
		if time.Since(lastWrite) >= 15*time.Second {
			if !writeSSE(c, ": keep-alive\n\n") {
				return
			}
			lastWrite = time.Now()
		}
	}
	writeFrame(c, "", "[DONE]")
}
