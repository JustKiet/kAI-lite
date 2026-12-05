"""Async engine, session factory, and request-scoped session plumbing.

HTTP requests share one session via a ContextVar set by
`db_session_middleware`. The ingestion consumer opens its own session.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator, Awaitable, Callable
from contextvars import ContextVar

from fastapi import Request, Response
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from knowledge_service.config import settings

engine = create_async_engine(
    settings.database_url,
    echo=settings.SQLALCHEMY_ECHO,
    future=True,
    pool_size=settings.DB_POOL_SIZE,
    max_overflow=settings.DB_MAX_OVERFLOW,
    pool_timeout=settings.DB_POOL_TIMEOUT,
    # Recycle before typical idle-connection reapers close them underneath us.
    pool_recycle=settings.DB_POOL_RECYCLE,
    pool_pre_ping=True,
)

async_session = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
)

_request_session: ContextVar[AsyncSession | None] = ContextVar(
    "_request_session", default=None
)


def get_current_session() -> AsyncSession:
    """Return the session bound to the current request (set by middleware)."""
    session = _request_session.get()
    if session is None:
        raise RuntimeError(
            "No DB session in request context — is db_session_middleware active?"
        )
    return session


async def get_async_session() -> AsyncGenerator[AsyncSession, None]:
    yield get_current_session()


async def db_session_middleware(
    request: Request, call_next: Callable[[Request], Awaitable[Response]]
) -> Response:
    """Open one session per request, shared by all DI-injected repos.

    Rollback is left to the endpoints/services (they call `commit()`); the
    session is always closed when the request ends.
    """
    async with async_session() as session:
        token = _request_session.set(session)
        try:
            response = await call_next(request)
            return response
        finally:
            _request_session.reset(token)
