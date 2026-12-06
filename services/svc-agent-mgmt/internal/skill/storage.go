package skill

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"time"

	"github.com/JustKiet/kai-desktop/services/svc-agent-mgmt/internal/platform/httpapi"
	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
	smithyhttp "github.com/aws/smithy-go/transport/http"
)

type Storage struct {
	client *s3.Client
	public *s3.PresignClient
	worker *s3.PresignClient
	bucket *string
}

func NewStorage(endpoint, public, worker, bucket, region, key, secret string) (*Storage, error) {
	if public == "" {
		public = endpoint
	}
	if worker == "" {
		worker = public
	}
	for _, address := range []string{endpoint, public, worker} {
		u, err := url.Parse(address)
		if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") ||
			u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
			return nil, errors.New("S3 endpoints must be absolute HTTP URLs without a path")
		}
	}
	if bucket == "" || region == "" || key == "" || secret == "" {
		return nil, errors.New("S3 bucket, region and both credentials are required")
	}
	newClient := func(address string) *s3.Client {
		return s3.New(s3.Options{
			Region:       region,
			BaseEndpoint: aws.String(address),
			UsePathStyle: true,
			Credentials: aws.CredentialsProviderFunc(func(context.Context) (aws.Credentials, error) {
				return aws.Credentials{AccessKeyID: key, SecretAccessKey: secret, Source: "agent service configuration"}, nil
			}),
			RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired,
			ResponseChecksumValidation: aws.ResponseChecksumValidationWhenRequired,
		})
	}
	return &Storage{client: newClient(endpoint), public: s3.NewPresignClient(newClient(public)), worker: s3.NewPresignClient(newClient(worker)), bucket: aws.String(bucket)}, nil
}

func (s *Storage) Ready(ctx context.Context) error {
	_, err := s.client.HeadBucket(ctx, &s3.HeadBucketInput{Bucket: s.bucket})
	return err
}

func s3Status(err error) int {
	var response *smithyhttp.ResponseError
	if errors.As(err, &response) {
		return response.HTTPStatusCode()
	}
	return 0
}

func (s *Storage) EnsureBucket(ctx context.Context) error {
	if err := s.Ready(ctx); s3Status(err) != http.StatusNotFound {
		return err
	}
	input := &s3.CreateBucketInput{Bucket: s.bucket}
	if region := s.client.Options().Region; region != "us-east-1" {
		input.CreateBucketConfiguration = &types.CreateBucketConfiguration{
			LocationConstraint: types.BucketLocationConstraint(region),
		}
	}
	_, err := s.client.CreateBucket(ctx, input)
	if s3Status(err) == http.StatusConflict {
		return s.Ready(ctx)
	}
	return err
}

func (s *Storage) ConfigureBucketCORS(ctx context.Context, origins []string) error {
	if len(origins) == 0 {
		return nil
	}
	_, err := s.client.PutBucketCors(ctx, &s3.PutBucketCorsInput{
		Bucket: s.bucket,
		CORSConfiguration: &types.CORSConfiguration{CORSRules: []types.CORSRule{{
			AllowedOrigins: origins, AllowedMethods: []string{"GET", "PUT", "HEAD"},
			AllowedHeaders: []string{"*"}, ExposeHeaders: []string{"ETag"}, MaxAgeSeconds: aws.Int32(3000),
		}}},
	})
	var api smithy.APIError
	if errors.As(err, &api) && api.ErrorCode() == "NotImplemented" {
		return nil
	}
	return err
}

func objectMissing(err error) bool {
	var api smithy.APIError
	return s3Status(err) == http.StatusNotFound ||
		(errors.As(err, &api) && api.ErrorCode() == "NoSuchKey")
}

func (s *Storage) put(ctx context.Context, key, contentType string, data []byte) error {
	_, err := s.client.PutObject(ctx, &s3.PutObjectInput{Bucket: s.bucket, Key: aws.String(key),
		ContentType: aws.String(contentType), Body: bytes.NewReader(data)})
	return err
}

func (s *Storage) get(ctx context.Context, key string, limit int64) ([]byte, error) {
	out, err := s.client.GetObject(ctx, &s3.GetObjectInput{Bucket: s.bucket, Key: aws.String(key)})
	if err != nil {
		return nil, err
	}
	defer out.Body.Close()
	if aws.ToInt64(out.ContentLength) > limit {
		return nil, httpapi.Invalid("Skill file exceeds the size limit")
	}
	data, err := io.ReadAll(io.LimitReader(out.Body, limit+1))
	if int64(len(data)) > limit {
		return nil, httpapi.Invalid("Skill file exceeds the size limit")
	}
	return data, err
}

func (s *Storage) exists(ctx context.Context, key string) (bool, error) {
	_, err := s.client.HeadObject(ctx, &s3.HeadObjectInput{Bucket: s.bucket, Key: aws.String(key)})
	if objectMissing(err) {
		return false, nil
	}
	return err == nil, err
}

func (s *Storage) Exists(ctx context.Context, key string) (bool, error) {
	return s.exists(ctx, key)
}

type blob struct {
	Key          string
	Size         int64
	LastModified *time.Time
}

func (s *Storage) list(ctx context.Context, prefix string) ([]blob, error) {
	pager := s3.NewListObjectsV2Paginator(s.client, &s3.ListObjectsV2Input{Bucket: s.bucket, Prefix: aws.String(prefix)})
	result := []blob{}
	for pager.HasMorePages() {
		page, err := pager.NextPage(ctx)
		if err != nil {
			return nil, err
		}
		for _, entry := range page.Contents {
			result = append(result, blob{aws.ToString(entry.Key), aws.ToInt64(entry.Size), entry.LastModified})
		}
	}
	return result, nil
}

func (s *Storage) remove(ctx context.Context, key string) error {
	_, err := s.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: s.bucket, Key: aws.String(key)})
	if objectMissing(err) {
		return nil
	}
	return err
}

func (s *Storage) removePrefix(ctx context.Context, prefix string) error {
	if prefix == "" {
		return errors.New("empty skill object prefix")
	}
	objects, err := s.list(ctx, prefix)
	if err != nil {
		return err
	}
	for _, o := range objects {
		if err := s.remove(ctx, o.Key); err != nil {
			return err
		}
	}
	return nil
}

func (s *Storage) RemovePrefix(ctx context.Context, prefix string) error {
	return s.removePrefix(ctx, prefix)
}

func (s *Storage) signPut(ctx context.Context, key string) (string, error) {
	result, err := s.public.PresignPutObject(ctx, &s3.PutObjectInput{Bucket: s.bucket, Key: aws.String(key)}, s3.WithPresignExpires(30*time.Minute))
	if err != nil {
		return "", err
	}
	return result.URL, nil
}

func (s *Storage) signGet(ctx context.Context, key string, worker bool) (string, error) {
	signer := s.public
	if worker {
		signer = s.worker
	}
	result, err := signer.PresignGetObject(ctx, &s3.GetObjectInput{Bucket: s.bucket, Key: aws.String(key)}, s3.WithPresignExpires(time.Hour))
	if err != nil {
		return "", err
	}
	return result.URL, nil
}
