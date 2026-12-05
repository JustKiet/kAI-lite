"""Re-embed chunks with the configured EMBEDDING_MODEL.

Run it after changing EMBEDDING_MODEL: vectors from different models live in
different spaces, so until every chunk is re-embedded, search mixes them.
Only chunks whose recorded model differs (or is unknown) are touched, in
batches committed one at a time, so it can be stopped and run again.

    python -m knowledge_service.reindex            # stale chunks only
    python -m knowledge_service.reindex --all      # every chunk
    python -m knowledge_service.reindex --dry-run  # just count
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import time
from collections.abc import Awaitable, Callable, Sequence

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from knowledge_service.config import settings as st
from knowledge_service.db.models import DocumentChunkDB

logger = logging.getLogger("knowledge_service.reindex")

Embed = Callable[[Sequence[str]], Awaitable[list[list[float]]]]


def _stale(all_chunks: bool):
    return True if all_chunks else DocumentChunkDB.embedding_model.is_distinct_from(st.EMBEDDING_MODEL)


async def count_stale(session: AsyncSession, all_chunks: bool = False) -> int:
    return (await session.execute(select(func.count()).select_from(DocumentChunkDB).where(_stale(all_chunks)))).scalar_one()


async def reindex(
    session_factory: Callable[[], AsyncSession],
    embed: Embed,
    *,
    all_chunks: bool = False,
    batch_size: int | None = None,
    progress: Callable[[int, int], None] | None = None,
) -> int:
    """Re-embed matching chunks; returns how many were updated."""
    batch_size = batch_size or st.EMBEDDING_BATCH_SIZE
    async with session_factory() as session:
        total = await count_stale(session, all_chunks)
    done, after = 0, ""
    while True:
        async with session_factory() as session:
            rows = (
                await session.execute(
                    select(DocumentChunkDB.id, DocumentChunkDB.text)
                    .where(_stale(all_chunks), DocumentChunkDB.id > after)
                    .order_by(DocumentChunkDB.id)
                    .limit(batch_size)
                )
            ).all()
            if not rows:
                return done
            vectors = await embed([text for _, text in rows])
            for (chunk_id, _), vector in zip(rows, vectors, strict=True):
                await session.execute(
                    update(DocumentChunkDB)
                    .where(DocumentChunkDB.id == chunk_id)
                    .values(embedding=list(vector), embedding_model=st.EMBEDDING_MODEL)
                )
            await session.commit()
        done += len(rows)
        after = rows[-1][0]
        if progress:
            progress(done, total)


async def _main(args: argparse.Namespace) -> int:
    from knowledge_service.container import Container
    from knowledge_service.db.session import async_session

    async with async_session() as session:
        stale = await count_stale(session, args.all)
    scope = "chunks" if args.all else f"chunks not embedded with {st.EMBEDDING_MODEL}"
    print(f"{stale} {scope}.")
    if args.dry_run or not stale:
        return 0
    embedder = Container().embedder()
    started = time.monotonic()
    done = await reindex(
        async_session,
        lambda texts: embedder.embed(texts, input_type="document"),
        all_chunks=args.all,
        progress=lambda n, total: print(f"  {n}/{total}", flush=True),
    )
    print(f"Re-embedded {done} chunks with {st.EMBEDDING_MODEL} in {time.monotonic() - started:.0f}s.")
    return 0


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--all", action="store_true", help="re-embed every chunk, not only stale ones")
    parser.add_argument("--dry-run", action="store_true", help="only count")
    logging.basicConfig(level=logging.WARNING)
    raise SystemExit(asyncio.run(_main(parser.parse_args())))


if __name__ == "__main__":
    main()
