package artifact

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/data"
	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/ent"
	"github.com/JustKiet/kai-desktop/services/svc-conversation/internal/ent/blobmetadata"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
	smithyhttp "github.com/aws/smithy-go/transport/http"
	"github.com/google/uuid"
)

const urlTTL = time.Hour
const defaultMIME = "application/octet-stream"

type Config struct {
	Endpoint, PublicEndpoint, WorkerEndpoint string
	Bucket, Region, Key, Secret              string
}

type Storage struct {
	objects        *s3.Client
	public, worker *s3.PresignClient
	bucket         *string
}

func NewStorage(config Config) (*Storage, error) {
	if config.PublicEndpoint == "" {
		config.PublicEndpoint = config.Endpoint
	}
	if config.WorkerEndpoint == "" {
		config.WorkerEndpoint = config.Endpoint
	}
	for _, endpoint := range []string{config.Endpoint, config.PublicEndpoint, config.WorkerEndpoint} {
		address, err := url.Parse(endpoint)
		if err != nil || address.Hostname() == "" || (address.Scheme != "http" && address.Scheme != "https") ||
			address.User != nil || (address.Path != "" && address.Path != "/") || address.RawQuery != "" || address.Fragment != "" {
			return nil, errors.New("S3 endpoints must be absolute HTTP URLs without a path")
		}
	}
	if config.Bucket == "" || config.Region == "" || config.Key == "" || config.Secret == "" {
		return nil, errors.New("S3 bucket, region and credentials are required")
	}
	client := func(endpoint string) *s3.Client {
		return s3.New(s3.Options{
			Region: config.Region, BaseEndpoint: aws.String(endpoint), UsePathStyle: true,
			Credentials: aws.CredentialsProviderFunc(func(context.Context) (aws.Credentials, error) {
				return aws.Credentials{AccessKeyID: config.Key, SecretAccessKey: config.Secret, Source: "conversation service configuration"}, nil
			}),
			RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired,
			ResponseChecksumValidation: aws.ResponseChecksumValidationWhenRequired,
		})
	}
	return &Storage{
		objects: client(config.Endpoint), bucket: aws.String(config.Bucket),
		public: s3.NewPresignClient(client(config.PublicEndpoint)), worker: s3.NewPresignClient(client(config.WorkerEndpoint)),
	}, nil
}

func s3Status(err error) int {
	var response *smithyhttp.ResponseError
	if errors.As(err, &response) {
		return response.HTTPStatusCode()
	}
	return 0
}

func (s *Storage) EnsureBucket(ctx context.Context, origins []string, logger *slog.Logger) error {
	_, err := s.objects.HeadBucket(ctx, &s3.HeadBucketInput{Bucket: s.bucket})
	if s3Status(err) == http.StatusNotFound {
		_, err = s.objects.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: s.bucket})
		if s3Status(err) == http.StatusConflict {
			_, err = s.objects.HeadBucket(ctx, &s3.HeadBucketInput{Bucket: s.bucket})
		}
	}
	if err != nil || len(origins) == 0 {
		return err
	}
	_, err = s.objects.PutBucketCors(ctx, &s3.PutBucketCorsInput{
		Bucket: s.bucket,
		CORSConfiguration: &types.CORSConfiguration{CORSRules: []types.CORSRule{{
			AllowedOrigins: origins, AllowedMethods: []string{"GET", "PUT", "HEAD"},
			AllowedHeaders: []string{"*"}, ExposeHeaders: []string{"ETag"}, MaxAgeSeconds: aws.Int32(3000),
		}}},
	})
	var apiError smithy.APIError
	if err != nil && (!errors.As(err, &apiError) || apiError.ErrorCode() != "NotImplemented") {
		logger.Warn("could not configure artifact bucket CORS", "error", err)
	}
	return nil
}

type Service struct {
	metadata *ent.BlobMetadataClient
	storage  *Storage
}

func New(metadata *ent.BlobMetadataClient, storage *Storage) *Service {
	return &Service{metadata: metadata, storage: storage}
}

type Upload struct {
	Filename    string  `json:"filename"`
	ContentType *string `json:"content_type"`
	Description *string `json:"description"`
}

type Reservation struct {
	BlobID string `json:"blob_id"`
	URL    string `json:"upload_url"`
}

type Ref struct {
	BlobID string `json:"blob_id"`
	Name   string `json:"name"`
	MIME   string `json:"mime"`
	Size   int    `json:"size"`
	Kind   string `json:"kind"`
}

type Confirmed struct {
	Ref
	URL *string `json:"url"`
}

func ref(meta *ent.BlobMetadata) Ref {
	mime := mimeType(meta.ContentType)
	kind := "file"
	if strings.HasPrefix(mime, "image/") {
		kind = "image"
	}
	return Ref{BlobID: meta.ID, Name: meta.OriginalFilename, MIME: mime, Size: meta.Size, Kind: kind}
}

func mimeType(contentType *string) string {
	if contentType != nil && *contentType != "" {
		return *contentType
	}
	return defaultMIME
}

func objectKey(userID, filename string) string {
	return "users/" + userID + "/" + uuid.NewString() + "_" + filename
}

func (s *Service) reserve(ctx context.Context, userID, key string, upload Upload) (*ent.BlobMetadata, error) {
	return s.metadata.Create().SetID(uuid.NewString()).SetBlobName(key).SetUserID(userID).
		SetOriginalFilename(upload.Filename).SetNillableContentType(upload.ContentType).
		SetNillableDescription(upload.Description).SetStatus("PROCESSING").Save(ctx)
}

func (s *Service) Reserve(ctx context.Context, userID string, upload Upload, internal bool) (Reservation, error) {
	key := objectKey(userID, upload.Filename)
	signer := s.storage.public
	if internal {
		signer = s.storage.worker
	}
	signed, err := signer.PresignPutObject(ctx, &s3.PutObjectInput{
		Bucket: s.storage.bucket, Key: &key, ContentType: aws.String(mimeType(upload.ContentType)),
	}, s3.WithPresignExpires(urlTTL))
	if err != nil {
		return Reservation{}, err
	}
	meta, err := s.reserve(ctx, userID, key, upload)
	if err != nil {
		return Reservation{}, err
	}
	return Reservation{BlobID: meta.ID, URL: signed.URL}, nil
}

func (s *Service) Upload(ctx context.Context, userID string, upload Upload, body io.Reader, size int64) (Ref, error) {
	key := objectKey(userID, upload.Filename)
	meta, err := s.reserve(ctx, userID, key, upload)
	if err != nil {
		return Ref{}, err
	}
	_, err = s.storage.objects.PutObject(ctx, &s3.PutObjectInput{
		Bucket: s.storage.bucket, Key: &key, ContentType: aws.String(mimeType(upload.ContentType)),
		ContentLength: &size, Body: body,
	})
	if err != nil {
		// Keep the reservation if the object cannot be removed. A timeout may
		// have happened after the object store accepted the PUT.
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		if _, deleteErr := s.storage.objects.DeleteObject(cleanup, &s3.DeleteObjectInput{
			Bucket: s.storage.bucket, Key: &key,
		}); deleteErr == nil {
			_ = s.metadata.DeleteOneID(meta.ID).Exec(cleanup)
		}
		return Ref{}, err
	}
	active, err := meta.Update().SetSize(int(size)).SetStatus("ACTIVE").Save(ctx)
	if err != nil {
		return Ref{}, err
	}
	return ref(active), nil
}

func (s *Service) Confirm(ctx context.Context, id, userID string) (Confirmed, error) {
	meta, err := s.metadata.Get(ctx, id)
	if ent.IsNotFound(err) {
		return Confirmed{}, data.ErrNotFound
	}
	if err != nil {
		return Confirmed{}, err
	}
	if meta.UserID != userID {
		return Confirmed{}, data.ErrForbidden
	}
	if meta.Status != "PROCESSING" && meta.Status != "ACTIVE" {
		return Confirmed{}, data.ErrConflict
	}
	head, err := s.storage.objects.HeadObject(ctx, &s3.HeadObjectInput{Bucket: s.storage.bucket, Key: &meta.BlobName})
	if s3Status(err) == http.StatusNotFound {
		return Confirmed{}, data.ErrNotFound
	}
	if err != nil {
		return Confirmed{}, err
	}
	size := aws.ToInt64(head.ContentLength)
	if size < 0 || size > math.MaxInt32 {
		return Confirmed{}, data.ErrConflict
	}
	meta, err = meta.Update().SetSize(int(size)).SetStatus("ACTIVE").Save(ctx)
	if err != nil {
		return Confirmed{}, err
	}
	return Confirmed{Ref: ref(meta), URL: s.downloadURL(ctx, meta.BlobName)}, nil
}

func (s *Service) downloadURL(ctx context.Context, key string) *string {
	signed, err := s.storage.public.PresignGetObject(ctx, &s3.GetObjectInput{
		Bucket: s.storage.bucket, Key: &key,
	}, s3.WithPresignExpires(urlTTL))
	if err != nil {
		return nil
	}
	return &signed.URL
}

func canAccess(meta *ent.BlobMetadata, userID string) bool {
	return meta.UserID == userID || meta.AccessLevel == "public" ||
		(meta.AccessLevel == "shared" && slices.Contains(meta.SharedWithUserIds, userID))
}

func (s *Service) Enrich(ctx context.Context, messages []data.Message, userID string) error {
	byMessage := make(map[int][]map[string]json.RawMessage)
	ids := make(map[string]struct{})
	for i, message := range messages {
		raw := message.Metadata["artifacts"]
		if len(raw) == 0 {
			continue
		}
		var refs []map[string]json.RawMessage
		if json.Unmarshal(raw, &refs) != nil {
			delete(message.Metadata, "artifacts")
			continue
		}
		byMessage[i] = refs
		for _, ref := range refs {
			var id string
			if json.Unmarshal(ref["blob_id"], &id) == nil && id != "" {
				ids[id] = struct{}{}
			}
		}
	}
	blobIDs := make([]string, 0, len(ids))
	for id := range ids {
		blobIDs = append(blobIDs, id)
	}
	urls := make(map[string]string, len(ids))
	for batch := range slices.Chunk(blobIDs, 1000) {
		rows, err := s.metadata.Query().Where(blobmetadata.IDIn(batch...)).All(ctx)
		if err != nil {
			return err
		}
		for _, meta := range rows {
			if canAccess(meta, userID) {
				if url := s.downloadURL(ctx, meta.BlobName); url != nil {
					urls[meta.ID] = *url
				}
			}
		}
	}
	for i, refs := range byMessage {
		enriched := make([]map[string]json.RawMessage, 0, len(refs))
		for _, ref := range refs {
			var id string
			if json.Unmarshal(ref["blob_id"], &id) != nil || urls[id] == "" {
				continue
			}
			ref["url"], _ = json.Marshal(urls[id])
			enriched = append(enriched, ref)
		}
		raw, err := json.Marshal(enriched)
		if err != nil {
			return err
		}
		messages[i].Metadata["artifacts"] = raw
	}
	return nil
}
