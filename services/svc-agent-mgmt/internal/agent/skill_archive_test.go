package agent

import (
	"archive/zip"
	"bytes"
	"io"
	"os"
	"testing"
)

func TestUnpackSkillRejectsUnsafeArchives(t *testing.T) {
	for _, tc := range []struct {
		name, file string
		mode       os.FileMode
	}{
		{name: "parent path", file: "package/../outside.txt", mode: 0600},
		{name: "absolute path", file: "/outside.txt", mode: 0600},
		{name: "symbolic link", file: "package/link", mode: 0600 | os.ModeSymlink},
		{name: "windows path", file: `package\outside.txt`, mode: 0600},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var archive bytes.Buffer
			z := zip.NewWriter(&archive)
			md, err := z.Create("package/SKILL.md")
			if err != nil {
				t.Fatal(err)
			}
			if _, err := io.WriteString(md, "---\nname: example\ndescription: Example\n---\n"); err != nil {
				t.Fatal(err)
			}
			header := zip.FileHeader{Name: tc.file}
			header.SetMode(tc.mode)
			if _, err := z.CreateHeader(&header); err != nil {
				t.Fatal(err)
			}
			if err := z.Close(); err != nil {
				t.Fatal(err)
			}
			if _, _, err := unpackSkill(archive.Bytes()); err == nil {
				t.Fatal("Unsafe skill archive accepted")
			}
		})
	}
}
