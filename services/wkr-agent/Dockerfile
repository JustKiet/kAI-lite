FROM python:3.14.10-slim-bookworm AS build
COPY --from=ghcr.io/astral-sh/uv:0.13.12 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
ENV UV_PROJECT_ENVIRONMENT=/app/.venv
WORKDIR /repo/services/wkr-agent
ARG INSTALL_SANDBOX=true

COPY libs/platform-queue/python /repo/libs/platform-queue/python
COPY services/wkr-agent/pyproject.toml services/wkr-agent/uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv \
    set --; if [ "$INSTALL_SANDBOX" = true ]; then set -- --extra sandbox; fi; \
    uv sync --locked --no-dev "$@" --no-install-project
COPY services/wkr-agent/README.md ./
COPY services/wkr-agent/src ./src
RUN --mount=type=cache,target=/root/.cache/uv \
    set --; if [ "$INSTALL_SANDBOX" = true ]; then set -- --extra sandbox; fi; \
    uv sync --locked --no-dev "$@" --no-editable

ENV TIKTOKEN_CACHE_DIR=/app/.tiktoken
RUN /app/.venv/bin/python -c "import tiktoken; tiktoken.get_encoding('o200k_base')"

FROM build AS test
COPY services/wkr-agent/tests ./tests
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --extra sandbox --no-editable
CMD ["/app/.venv/bin/python", "-m", "pytest", "-q"]

FROM python:3.14.10-slim-bookworm
ENV PATH=/app/.venv/bin:$PATH \
    TIKTOKEN_CACHE_DIR=/app/.tiktoken \
    PYTHONUNBUFFERED=1
WORKDIR /app
RUN useradd --uid 10001 --create-home app
COPY --from=build --chown=app:app /app/.venv ./.venv
COPY --from=build --chown=app:app /app/.tiktoken ./.tiktoken
USER app

CMD ["python", "-m", "agent_worker.main"]
