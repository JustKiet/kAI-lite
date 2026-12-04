package skill

import (
	"archive/zip"
	"bytes"
	"io"
	"mime"
	"path"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/common"
	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
	"go.yaml.in/yaml/v3"
)

const (
	maxSkillFiles = 1024
	maxSkillBytes = 25 << 20
	maxSingleFile = 10 << 20
)

var (
	uploadID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
)

type frontmatter struct {
	Name         string   `yaml:"name"`
	Description  string   `yaml:"description"`
	AllowedTools []string `yaml:"allowed-tools,omitempty"`
}

func renderSkill(md frontmatter, body string) ([]byte, error) {
	header, err := yaml.Marshal(md)
	if err != nil {
		return nil, err
	}
	return []byte("---\n" + string(header) + "---\n\n" + strings.TrimRightFunc(body, unicode.IsSpace) + "\n"), nil
}

func validateSkill(name, displayName, description string) error {
	if !common.ValidResourceSlug(name) {
		return httpapi.Invalid("Skill name must be 2–64 lowercase letters, numbers or hyphens")
	}
	if utf8.RuneCountInString(displayName) > 255 || utf8.RuneCountInString(description) > 1024 {
		return httpapi.Invalid("Skill display name or description is too long")
	}
	return nil
}

func parseFrontmatter(raw []byte) (frontmatter, error) {
	body := strings.ReplaceAll(string(raw), "\r\n", "\n")
	first, body, ok := strings.Cut(body, "\n")
	if !ok || strings.TrimSpace(first) != "---" {
		return frontmatter{}, httpapi.Invalid("SKILL.md must start with YAML frontmatter")
	}
	var header strings.Builder
	for line := range strings.SplitSeq(body, "\n") {
		if strings.TrimSpace(line) != "---" {
			header.WriteString(line)
			header.WriteByte('\n')
			continue
		}
		var fields map[string]yaml.Node
		if err := yaml.Unmarshal([]byte(header.String()), &fields); err != nil {
			break
		}
		name, desc := fields["name"], fields["description"]
		if name.Tag != "!!str" || desc.Tag != "!!str" {
			break
		}
		md := frontmatter{Name: name.Value, Description: desc.Value}
		tools, exists := fields["allowed-tools"]
		if exists && tools.Tag != "!!null" {
			if tools.Kind != yaml.SequenceNode {
				break
			}
			md.AllowedTools = make([]string, 0, len(tools.Content))
			for _, tool := range tools.Content {
				if tool.Tag != "!!str" {
					return frontmatter{}, httpapi.Invalid("allowed-tools must be a list of strings")
				}
				md.AllowedTools = append(md.AllowedTools, tool.Value)
			}
		}
		return md, nil
	}
	return frontmatter{}, httpapi.Invalid("SKILL.md has invalid YAML frontmatter")
}

func safePath(p string) bool {
	if p == "" || path.Clean(p) != p || strings.ContainsAny(p, "\\:\x00") || strings.HasPrefix(p, "/") || !utf8.ValidString(p) {
		return false
	}
	for part := range strings.SplitSeq(p, "/") {
		if part == "." || part == ".." {
			return false
		}
	}
	return true
}

func contentType(name string) string {
	if name == "SKILL.md" {
		return "text/markdown"
	}
	if typ := mime.TypeByExtension(path.Ext(name)); typ != "" {
		return typ
	}
	return "application/octet-stream"
}

func unpackSkill(data []byte) (frontmatter, map[string][]byte, error) {
	archive, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return frontmatter{}, nil, httpapi.Invalid("Invalid skill ZIP")
	}
	if len(archive.File) > maxSkillFiles {
		return frontmatter{}, nil, httpapi.Invalid("Skill ZIP contains too many entries")
	}
	var total uint64
	commonRoot := ""
	files := map[string][]byte{}
	for _, entry := range archive.File {
		name := strings.TrimSuffix(entry.Name, "/")
		if !safePath(name) {
			return frontmatter{}, nil, httpapi.Invalid("Skill ZIP contains an unsafe path")
		}
		if entry.FileInfo().IsDir() {
			continue
		}
		if !entry.Mode().IsRegular() || entry.UncompressedSize64 > maxSingleFile {
			return frontmatter{}, nil, httpapi.Invalid("Skill ZIP contains a special file or a file exceeding the size limit")
		}
		if _, exists := files[name]; exists {
			return frontmatter{}, nil, httpapi.Invalid("Skill ZIP contains duplicate paths")
		}
		total += entry.UncompressedSize64
		if total > maxSkillBytes {
			return frontmatter{}, nil, httpapi.Invalid("Uncompressed skill ZIP exceeds the size limit")
		}
		root, _, _ := strings.Cut(name, "/")
		if len(files) == 0 && root != name {
			commonRoot = root + "/"
		}
		if !strings.HasPrefix(name, commonRoot) {
			commonRoot = ""
		}
		rc, err := entry.Open()
		if err != nil {
			return frontmatter{}, nil, httpapi.Invalid("Invalid skill ZIP member")
		}
		content, err := io.ReadAll(io.LimitReader(rc, int64(entry.UncompressedSize64)+1))
		rc.Close()
		if err != nil || uint64(len(content)) != entry.UncompressedSize64 {
			return frontmatter{}, nil, httpapi.Invalid("Invalid skill ZIP member")
		}
		files[name] = content
	}
	relative := make(map[string][]byte, len(files))
	for name, data := range files {
		name = strings.TrimPrefix(name, commonRoot)
		for parent := path.Dir(name); parent != "."; parent = path.Dir(parent) {
			if _, exists := files[commonRoot+parent]; exists {
				return frontmatter{}, nil, httpapi.Invalid("Skill ZIP contains a file used as a directory")
			}
		}
		relative[name] = data
	}
	content, ok := relative["SKILL.md"]
	if !ok {
		return frontmatter{}, nil, httpapi.Invalid("Skill ZIP must contain a root SKILL.md")
	}
	md, err := parseFrontmatter(content)
	return md, relative, err
}
