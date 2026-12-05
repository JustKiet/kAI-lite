package app

import (
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/artifact"
	"github.com/gin-gonic/gin"
)

func validUpload(c *gin.Context, upload artifact.Upload) bool {
	if upload.Filename == "" || utf8.RuneCountInString(upload.Filename) > 255 || strings.ContainsRune(upload.Filename, 0) {
		invalid(c, "filename", "A filename of at most 255 characters is required")
		return false
	}
	if upload.ContentType != nil && (len(*upload.ContentType) > 100 || strings.ContainsAny(*upload.ContentType, "\r\n\x00")) {
		invalid(c, "content_type", "Expected a valid content type of at most 100 characters")
		return false
	}
	return true
}

func (a *Application) reserveBlob(c *gin.Context) {
	var upload artifact.Upload
	if !decode(c, &upload) || !validUpload(c, upload) {
		return
	}
	p := principal(c)
	result, err := a.artifacts.Reserve(c.Request.Context(), p.UserID, upload, p.Via == "service")
	a.respond(c, http.StatusCreated, result, err)
}

func (a *Application) confirmBlob(c *gin.Context) {
	result, err := a.artifacts.Confirm(c.Request.Context(), c.Param("id"), principal(c).UserID)
	a.respond(c, http.StatusOK, result, err)
}

func (a *Application) uploadBlob(c *gin.Context) {
	// Allow multipart framing in addition to the configured file limit. Large
	// parts spool to disk, which keeps the upload body seekable for S3 retries.
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, a.config.UploadLimit+(1<<20))
	if err := c.Request.ParseMultipartForm(1 << 20); err != nil {
		var sizeErr *http.MaxBytesError
		if errors.As(err, &sizeErr) {
			c.JSON(http.StatusRequestEntityTooLarge, gin.H{"detail": "Artifact exceeds the upload limit"})
		} else {
			invalid(c, "file", "Expected a multipart file")
		}
		return
	}
	defer c.Request.MultipartForm.RemoveAll()
	file, header, err := c.Request.FormFile("file")
	if err != nil {
		invalid(c, "file", "A file is required")
		return
	}
	defer file.Close()
	if header.Size > a.config.UploadLimit {
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"detail": "Artifact exceeds the upload limit"})
		return
	}
	upload := artifact.Upload{Filename: header.Filename}
	if value := header.Header.Get("Content-Type"); value != "" {
		upload.ContentType = &value
	}
	if values := c.Request.MultipartForm.Value["description"]; len(values) > 0 {
		upload.Description = &values[0]
	}
	if !validUpload(c, upload) {
		return
	}
	result, err := a.artifacts.Upload(c.Request.Context(), principal(c).UserID, upload, file, header.Size)
	a.respond(c, http.StatusCreated, result, err)
}
