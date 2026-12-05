class KnowledgeError(Exception):
    """Base class; mapped to HTTP statuses in main.py."""


class NotFoundError(KnowledgeError):
    """404 — also used when the caller cannot see the resource, so existence
    is not disclosed."""


class ForbiddenError(KnowledgeError):
    """403 — the caller can see it but may not do this."""


class InvalidRequestError(KnowledgeError):
    """400."""


class PayloadTooLargeError(KnowledgeError):
    """413, with a structured detail."""

    def __init__(self, code: str, message: str, **extra: object) -> None:
        super().__init__(message)
        self.detail = {"code": code, "message": message, **extra}


class UnsupportedMediaError(KnowledgeError):
    """415."""


class ConflictError(KnowledgeError):
    """409."""


class UpstreamError(KnowledgeError):
    """502 — a dependency (storage, model gateway, another service) failed."""
