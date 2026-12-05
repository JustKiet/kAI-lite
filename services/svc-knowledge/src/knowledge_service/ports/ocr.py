"""OCR for scanned documents: page image in, text out.

No engine ships yet (OCR_ENGINE=none). To add one — Tesseract, PaddleOCR,
a vision model behind LiteLLM, … — implement OcrPort, register a factory in
adapters/ocr.py under a name, and set OCR_ENGINE to it. The extractor calls
it for every PDF page without a usable text layer.
"""

from abc import ABC, abstractmethod
from collections.abc import Sequence


class OcrPort(ABC):
    #: Shown in logs and errors.
    name: str = "ocr"

    @abstractmethod
    def recognize(self, png: bytes, languages: Sequence[str]) -> str:
        """Text on one page image (PNG). Synchronous: it runs in the
        extraction worker thread. Raise on failure; return "" for a blank page."""
