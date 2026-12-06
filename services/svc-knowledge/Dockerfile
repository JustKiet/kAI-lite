FROM python:3.12-slim-bookworm AS build
COPY --from=ghcr.io/astral-sh/uv:0.13.12 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
ENV UV_PROJECT_ENVIRONMENT=/app/.venv
WORKDIR /repo/services/svc-knowledge

COPY libs/platform-queue/python /repo/libs/platform-queue/python
COPY services/svc-knowledge/pyproject.toml services/svc-knowledge/uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --no-install-project
COPY services/svc-knowledge/README.md ./
COPY services/svc-knowledge/src ./src
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --no-editable

FROM build AS test
COPY services/svc-knowledge/alembic.ini ./
COPY services/svc-knowledge/tests ./tests
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-editable
CMD ["/app/.venv/bin/python", "-m", "pytest", "-q"]

FROM python:3.12-slim-bookworm
ENV PATH=/app/.venv/bin:$PATH PYTHONUNBUFFERED=1
WORKDIR /app
RUN useradd --uid 10001 --create-home app
COPY --from=build --chown=app:app /app/.venv ./.venv
COPY --chown=app:app services/svc-knowledge/alembic.ini ./
USER app

CMD ["/bin/sh", "-c", "alembic upgrade head && exec python -m knowledge_service.main"]
