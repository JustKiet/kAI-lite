"""Uploaded file → markdown pages.

PDFs are read page by page (pdfplumber, installed with MarkItDown's `pdf`
extra), so page numbers in `@doc:3` mentions always mean the PDF's own pages:
MarkItDown joins pages with blank lines whenever any page looks like a form,
and splitting on form feeds — what agensus did — then yields one giant page.
PowerPoint decks become one page per slide; other formats go through
MarkItDown whole and form a single page.
"""

from __future__ import annotations

import io
import re

from knowledge_service.config import settings as st
from knowledge_service.ports.models import ExtractorPort
from knowledge_service.ports.ocr import OcrPort
from knowledge_service.types import ExtractedDocument

SUPPORTED_EXTENSIONS = {
    "pdf": "pdf",
    "docx": "docx",
    "pptx": "pptx",
    "xlsx": "xlsx",
    "csv": "csv",
    "txt": "txt",
    "md": "md",
    "markdown": "md",
    "html": "html",
    "htm": "html",
    "json": "json",
}

_SLIDE_MARKER = re.compile(r"^<!-- Slide number: \d+ -->\s*$", re.MULTILINE)


def extension_of(filename: str) -> str:
    return filename.rsplit(".", 1)[-1].lower() if "." in filename else ""


def is_supported(filename: str) -> bool:
    return extension_of(filename) in SUPPORTED_EXTENSIONS


class MarkItDownExtractor(ExtractorPort):
    def __init__(self, ocr: OcrPort | None = None) -> None:
        from markitdown import MarkItDown

        self._md = MarkItDown(enable_plugins=False)
        self._ocr = ocr

    def extract(self, data: bytes, filename: str, content_type: str | None) -> ExtractedDocument:
        ext = extension_of(filename)
        doc_type = SUPPORTED_EXTENSIONS.get(ext)
        if doc_type is None:
            raise ValueError(f"Unsupported file type: .{ext or '?'}")
        if doc_type == "pdf":
            pages = self._pdf_pages(data)
        else:
            from markitdown import StreamInfo

            result = self._md.convert_stream(
                io.BytesIO(data), stream_info=StreamInfo(extension=f".{ext}", mimetype=content_type or None)
            )
            text = result.markdown or ""
            pages = [p.strip() for p in _SLIDE_MARKER.split(text)] if doc_type == "pptx" else [text.strip()]
        pages = [p for p in pages if p]
        if not pages:
            if doc_type == "pdf" and self._ocr is None:
                raise ValueError("No text could be extracted: the PDF looks scanned, and OCR is off (OCR_ENGINE=none)")
            raise ValueError("No text could be extracted (empty document?)")
        return ExtractedDocument(pages=pages, document_type=doc_type)

    def _pdf_pages(self, data: bytes) -> list[str]:
        import pdfplumber

        pages: list[str] = []
        with pdfplumber.open(io.BytesIO(data)) as pdf:
            for page in pdf.pages:
                text = (page.extract_text() or "").strip()
                if self._ocr is not None and len(text) < st.OCR_MIN_TEXT_CHARS:
                    text = self._recognize(page) or text  # a scanned page: no usable text layer
                pages.append(text)
                page.close()  # pdfplumber caches per page; keep memory flat
        # Keep empty pages as placeholders so numbering matches the PDF.
        if not any(pages):
            return []
        return [p or "(no text on this page)" for p in pages]

    def _recognize(self, page) -> str:
        assert self._ocr is not None
        image = page.to_image(resolution=st.OCR_RENDER_DPI).original
        png = io.BytesIO()
        image.save(png, format="PNG")
        return (self._ocr.recognize(png.getvalue(), st.OCR_LANGUAGES) or "").strip()
