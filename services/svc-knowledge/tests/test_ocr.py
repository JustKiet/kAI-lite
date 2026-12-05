"""The OCR port: scanned PDF pages go to the configured engine; none by default."""

import io

import pytest

from knowledge_service.adapters.extractor import MarkItDownExtractor
from knowledge_service.adapters.ocr import ENGINES, build_ocr
from knowledge_service.ports.ocr import OcrPort


def scanned_pdf(pages: int = 2) -> bytes:
    """Pages with no text layer — what a scanner produces, minus the picture."""
    import pypdfium2 as pdfium

    pdf = pdfium.PdfDocument.new()
    for _ in range(pages):
        pdf.new_page(612, 792)
    out = io.BytesIO()
    pdf.save(out)
    return out.getvalue()


class FakeOcr(OcrPort):
    name = "fake"

    def __init__(self):
        self.calls = []

    def recognize(self, png, languages):
        assert png.startswith(b"\x89PNG")
        self.calls.append(tuple(languages))
        return f"recognized page {len(self.calls)}"


def test_scanned_pages_are_recognized_page_by_page():
    ocr = FakeOcr()
    doc = MarkItDownExtractor(ocr=ocr).extract(scanned_pdf(2), "scan.pdf", "application/pdf")
    assert doc.pages == ["recognized page 1", "recognized page 2"]
    assert ocr.calls == [("eng",), ("eng",)]


def test_without_an_engine_a_scan_fails_with_the_reason():
    with pytest.raises(ValueError, match="OCR_ENGINE=none"):
        MarkItDownExtractor().extract(scanned_pdf(1), "scan.pdf", "application/pdf")


def test_pages_with_text_skip_ocr():
    from tests.test_extraction_and_retrieval import two_page_pdf

    ocr = FakeOcr()
    doc = MarkItDownExtractor(ocr=ocr).extract(two_page_pdf("A page with a real text layer, long enough.", "And a second page of real text."), "t.pdf", None)
    assert ocr.calls == [] and "real text layer" in doc.pages[0]


def test_engines_are_chosen_by_name(monkeypatch):
    assert build_ocr("none") is None
    with pytest.raises(ValueError, match="not available"):
        build_ocr("tesseract")
    monkeypatch.setitem(ENGINES, "fake", FakeOcr)
    assert isinstance(build_ocr("fake"), FakeOcr)
