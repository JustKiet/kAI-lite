"""OCR engine registry (see ports/ocr.py). Empty until an engine is chosen."""

from __future__ import annotations

from collections.abc import Callable

from knowledge_service.ports.ocr import OcrPort

#: name → factory. Register an engine here, then set OCR_ENGINE=<name>.
ENGINES: dict[str, Callable[[], OcrPort]] = {}


def build_ocr(engine: str) -> OcrPort | None:
    """The configured engine, or None for OCR_ENGINE=none."""
    name = (engine or "none").strip().lower()
    if name == "none":
        return None
    factory = ENGINES.get(name)
    if factory is None:
        available = ", ".join(sorted(ENGINES)) or "none yet"
        raise ValueError(
            f"OCR_ENGINE={engine!r} is not available (registered: {available}). "
            "Implement OcrPort and register it in knowledge_service/adapters/ocr.py."
        )
    return factory()
