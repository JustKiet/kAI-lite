// Command launch loads only the workload's approved runtime keys before exec.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

func settings(data []byte, required, optional string) (map[string]string, error) {
	var fields map[string]string
	if json.Unmarshal(data, &fields) != nil || len(fields) == 0 {
		return nil, errors.New("expected a JSON object of strings")
	}
	allowed := map[string]bool{}
	for _, name := range strings.Fields(required) {
		if strings.TrimSpace(fields[name]) == "" {
			return nil, fmt.Errorf("missing %s", name)
		}
		allowed[name] = true
	}
	for _, name := range strings.Fields(optional) {
		allowed[name] = true
	}
	for key, value := range fields {
		if !allowed[key] || strings.ContainsRune(value, 0) {
			return nil, errors.New("invalid or unexpected runtime field")
		}
	}
	return fields, nil
}

func run() error {
	if len(os.Args) == 3 && os.Args[1] == "--probe" {
		client := http.Client{Timeout: 3 * time.Second}
		res, err := client.Get(os.Args[2])
		if err != nil {
			return err
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			return fmt.Errorf("probe failed: %d", res.StatusCode)
		}
		return nil
	}
	if len(os.Args) < 2 {
		return errors.New("missing command")
	}
	data, err := os.ReadFile("/run/kai.json")
	if err != nil {
		return err
	}
	fields, err := settings(data, os.Getenv("KAI_REQUIRED")+" "+os.Getenv("KAI_BROKER_KEYS"), os.Getenv("KAI_OPTIONAL"))
	if err != nil {
		return err
	}
	for k, v := range fields {
		if err := os.Setenv(k, v); err != nil {
			return fmt.Errorf("cannot set %s", k)
		}
	}
	path, err := exec.LookPath(os.Args[1])
	if err != nil {
		return err
	}
	return syscall.Exec(path, os.Args[1:], os.Environ())
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "kai-launch:", err)
		os.Exit(1)
	}
}
