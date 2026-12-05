"""S3-compatible storage for uploaded originals.

SigV4 covers the Host header. Sign desktop and worker URLs against the
endpoint each caller can reach. boto3 network calls run in a thread.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Optional, Sequence

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from knowledge_service.config import settings as st
from knowledge_service.exceptions import UpstreamError
from knowledge_service.ports.storage import ObjectStoragePort

logger = logging.getLogger(__name__)


def _client(session: boto3.Session, endpoint: str) -> Any:
    scheme = "https" if st.S3_SECURE else "http"
    return session.client(
        "s3",
        endpoint_url=endpoint if "://" in endpoint else f"{scheme}://{endpoint}",
        config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
    )


def ensure_bucket(client: Any, bucket: str, allowed_origins: Optional[Sequence[str]] = None) -> None:
    """Create the bucket if missing and let the app's origins (default:
    CORS_ALLOW_ORIGINS) PUT/GET presigned URLs from a browser. MinIO ignores
    bucket CORS and applies MINIO_API_CORS_ALLOW_ORIGIN instead."""
    origins = list(allowed_origins if allowed_origins is not None else st.CORS_ALLOW_ORIGINS)
    try:
        client.head_bucket(Bucket=bucket)
    except ClientError as e:
        if str(e.response.get("Error", {}).get("Code", "")) in {"404", "NoSuchBucket", "NotFound"}:
            client.create_bucket(Bucket=bucket)
            logger.info("Created bucket %r", bucket)
        else:
            raise
    try:
        client.put_bucket_cors(
            Bucket=bucket,
            CORSConfiguration={
                "CORSRules": [
                    {
                        "AllowedOrigins": origins,
                        "AllowedMethods": ["GET", "PUT", "HEAD"],
                        "AllowedHeaders": ["*"],
                        "ExposeHeaders": ["ETag"],
                        "MaxAgeSeconds": 3000,
                    }
                ]
            },
        )
    except ClientError as e:
        if str(e.response.get("Error", {}).get("Code", "")) == "NotImplemented":
            logger.info("Bucket CORS is not supported here (MinIO uses MINIO_API_CORS_ALLOW_ORIGIN)")
        else:
            logger.warning("Could not set CORS on %r: %s", bucket, e)
    except BotoCoreError as e:
        logger.warning("Could not set CORS on %r: %s", bucket, e)


class S3ObjectStorage(ObjectStoragePort):
    def __init__(self, bucket: Optional[str] = None) -> None:
        self.bucket = bucket or st.S3_BUCKET_NAME
        session = boto3.Session(st.S3_ACCESS_KEY, st.S3_SECRET_KEY, region_name=st.S3_REGION)
        self.client = _client(session, st.S3_ENDPOINT)
        self._signer = _client(session, st.S3_PUBLIC_ENDPOINT)
        self._worker_signer = _client(session, st.S3_WORKER_ENDPOINT) if st.S3_WORKER_ENDPOINT else self._signer

    def presigned_put(self, key: str, content_type: Optional[str]) -> str:
        params: dict[str, Any] = {"Bucket": self.bucket, "Key": key}
        if content_type:
            params["ContentType"] = content_type
        return self._signer.generate_presigned_url(
            "put_object", Params=params, ExpiresIn=st.PRESIGNED_URL_TTL_SECONDS
        )

    def presigned_get(self, key: str, filename: str, *, for_service: bool = False) -> str:
        safe = filename.replace('"', "")
        signer = self._worker_signer if for_service else self._signer
        return signer.generate_presigned_url(
            "get_object",
            Params={"Bucket": self.bucket, "Key": key, "ResponseContentDisposition": f'attachment; filename="{safe}"'},
            ExpiresIn=st.PRESIGNED_URL_TTL_SECONDS,
        )

    async def size(self, key: str) -> Optional[int]:
        try:
            head = await asyncio.to_thread(self.client.head_object, Bucket=self.bucket, Key=key)
        except ClientError as e:
            if str(e.response.get("Error", {}).get("Code", "")) in {"404", "NoSuchKey", "NotFound"}:
                return None
            raise UpstreamError(f"Storage check failed: {e}") from e
        return int(head["ContentLength"])

    async def read(self, key: str) -> bytes:
        try:
            obj = await asyncio.to_thread(self.client.get_object, Bucket=self.bucket, Key=key)
            return await asyncio.to_thread(obj["Body"].read)
        except (ClientError, BotoCoreError) as e:
            raise UpstreamError(f"Storage read failed: {e}") from e

    async def delete(self, key: str) -> None:
        try:
            await asyncio.to_thread(self.client.delete_object, Bucket=self.bucket, Key=key)
        except (ClientError, BotoCoreError):
            logger.warning("Could not delete object %s", key, exc_info=True)
