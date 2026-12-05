FROM python:3.14.10-slim-bookworm AS build
COPY --from=ghcr.io/astral-sh/uv:0.13.12 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
WORKDIR /app

COPY pyproject.toml uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --extra sandbox --no-install-project
COPY README.md ./
COPY src ./src
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --extra sandbox --no-editable

ENV TIKTOKEN_CACHE_DIR=/app/.tiktoken
RUN .venv/bin/python -c "import tiktoken; tiktoken.get_encoding('o200k_base')"

FROM build AS test
COPY tests ./tests
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --extra sandbox --no-editable
CMD [".venv/bin/python", "-m", "pytest", "-q"]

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
