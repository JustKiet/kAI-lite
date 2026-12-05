"""@-mentioned documents → injected context (agensus `context/mention.py` and
the document half of `context/injection.py`).

Mentions arrive structured when the user picked them from autocomplete
(`mentioned_documents` on the queue); otherwise they are parsed from the text:

    @name   @"quoted name"   @name:3   @name:2-5

A summary mention injects the document's summary, a page or range injects
the page text (capped at TOKEN_LIMIT). Every failure — not found, not ready,
too long — becomes a short note instead, so the model can tell the user
rather than silently answering without the document.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Sequence
from dataclasses import dataclass

from agent_worker.context.injection import InjectedContext
from agent_worker.context.token_counter import TOKEN_LIMIT, count_tokens
from agent_worker.ports.knowledge import DocumentNotFound, KnowledgePort
from agent_worker.types import DocumentMention

logger = logging.getLogger(__name__)

CTX_SUMMARY = "document_summary_context"
CTX_PAGE = "document_page_context"
CTX_PAGE_RANGE = "document_page_range_context"
CTX_ERROR = "document_mention_error_context"

# Additions to agensus' pattern: the lookbehind keeps e-mail addresses such as
# a@b.com from reading as a mention of "b.com", and trailing punctuation
# ("what's in @report.pdf?") is not part of the name.
_MENTION = re.compile(r'(?<!\S)@(?:"([^"]+)"(?::(\d+)(?:-(\d+))?)?|(\S+))')
_SUFFIX = re.compile(r"^(.+?)(?::(\d+)(?:-(\d+))?)?$")
_TRAILING = ".,;!?)"


@dataclass(frozen=True)
class ParsedMention:
    name: str
    mention_type: str
    page_number: int | None = None
    start_page: int | None = None
    end_page: int | None = None


def parse_document_mentions(content: str) -> list[ParsedMention]:
    out: list[ParsedMention] = []
    for m in _MENTION.finditer(content):
        if m.group(1) is not None:
            name, first, second = m.group(1), m.group(2), m.group(3)
        else:
            parts = _SUFFIX.match(m.group(4).rstrip(_TRAILING))
            if parts is None:
                continue
            name, first, second = parts.group(1), parts.group(2), parts.group(3)
        if not name:
            continue
        if first is not None and second is not None:
            start, end = sorted((int(first), int(second)))
            out.append(ParsedMention(name, "page_range", start_page=start, end_page=end))
        elif first is not None:
            out.append(ParsedMention(name, "page", page_number=int(first)))
        else:
            out.append(ParsedMention(name, "summary"))
    return out


def _label(name: str, mention: DocumentMention) -> str:
    if mention.mention_type == "page":
        return f"@{name}:{mention.page_number or 1}"
    if mention.mention_type == "page_range":
        return f"@{name}:{mention.start_page or 1}-{mention.end_page or 1}"
    return f"@{name}"


async def _resolve_one(port: KnowledgePort, mention: DocumentMention, user_id: str) -> InjectedContext:
    name = mention.document_name
    query = _label(name, mention)
    try:
        if mention.mention_type == "summary":
            _title, summary = await port.summary(mention.document_id, user_id)
            if not summary:
                return InjectedContext(CTX_ERROR, query, f'[Document Context: "{name}"]\nNo summary is available for this document yet.')
            return InjectedContext(CTX_SUMMARY, query, f'[Document Context: "{name}" — Summary]\n{summary}')
        if mention.mention_type == "page":
            page = mention.page_number or 1
            pages = await port.pages(mention.document_id, page, page, user_id)
            if not pages:
                return InjectedContext(CTX_ERROR, query, f'[Document Context Error: "{name}" page {page}]\nPage not found.')
            return InjectedContext(CTX_PAGE, query, f'[Document Context: "{name}" — Page {page}]\n{pages[0][1]}')
        start, end = mention.start_page or 1, mention.end_page or (mention.start_page or 1)
        pages = await port.pages(mention.document_id, start, end, user_id)
        if not pages:
            return InjectedContext(
                CTX_ERROR, query, f'[Document Context Error: "{name}" pages {start}-{end}]\nNo pages found in that range.'
            )
        combined = "\n\n".join(f"--- Page {n} ---\n{text}" for n, text in pages)
        tokens = count_tokens(combined)
        if tokens > TOKEN_LIMIT:
            return InjectedContext(
                CTX_ERROR,
                query,
                f'[Document Context Error: "{name}" pages {start}-{end}]\n'
                f"That range is about {tokens:,} tokens, over the {TOKEN_LIMIT:,} limit. "
                "Ask the user for a shorter range.",
            )
        return InjectedContext(CTX_PAGE_RANGE, query, f'[Document Context: "{name}" — Pages {start}-{end}]\n{combined}')
    except DocumentNotFound:
        return InjectedContext(CTX_ERROR, query, f'[Document Context Error: "{name}"]\nDocument not found.')
    except Exception:  # noqa: BLE001
        logger.exception("Could not load mentioned document %s", mention.document_id)
        return InjectedContext(CTX_ERROR, query, f'[Document Context Error: "{name}"]\nThe document could not be loaded.')


async def resolve_document_mentions(
    port: KnowledgePort,
    user_id: str,
    structured: Sequence[DocumentMention],
    text: str,
) -> list[InjectedContext]:
    """Structured mentions win; typed ones are resolved by exact title."""
    if structured:
        return [await _resolve_one(port, m, user_id) for m in structured]
    items: list[InjectedContext] = []
    for parsed in parse_document_mentions(text):
        try:
            doc = await port.find_by_title(parsed.name, user_id)
        except Exception:  # noqa: BLE001
            logger.exception("Could not look up @%s", parsed.name)
            doc = None
        if doc is None:
            items.append(
                InjectedContext(
                    CTX_ERROR,
                    f"@{parsed.name}",
                    f'[Document Context Error: "{parsed.name}"]\n'
                    f"The user mentioned @{parsed.name} but no document with that name exists.",
                )
            )
            continue
        mention = DocumentMention(
            document_id=doc.id,
            document_name=parsed.name,
            mention_type=parsed.mention_type,  # type: ignore[arg-type]
            page_number=parsed.page_number,
            start_page=parsed.start_page,
            end_page=parsed.end_page,
        )
        items.append(await _resolve_one(port, mention, user_id))
    return items
