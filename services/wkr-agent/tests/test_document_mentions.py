"""@-mention parsing (ported from agensus test_mention_parser.py)."""


from agent_worker.context.documents import parse_document_mentions


class TestParseDocumentMentions:
    def test_no_mentions(self):
        assert parse_document_mentions("hello world") == []

    def test_empty_string(self):
        assert parse_document_mentions("") == []

    # ── Unquoted summary ─────────────────────────────────────────────

    def test_unquoted_summary(self):
        result = parse_document_mentions("check @report.pdf")
        assert len(result) == 1
        m = result[0]
        assert m.name == "report.pdf"
        assert m.mention_type == "summary"
        assert m.page_number is None
        assert m.start_page is None
        assert m.end_page is None

    def test_unquoted_summary_at_start(self):
        result = parse_document_mentions("@report.pdf please summarize")
        assert len(result) == 1
        assert result[0].name == "report.pdf"
        assert result[0].mention_type == "summary"

    def test_unquoted_summary_at_end(self):
        result = parse_document_mentions("summarize @report.pdf")
        assert len(result) == 1
        assert result[0].name == "report.pdf"

    # ── Quoted summary ───────────────────────────────────────────────

    def test_quoted_summary(self):
        result = parse_document_mentions('see @"My Report"')
        assert len(result) == 1
        m = result[0]
        assert m.name == "My Report"
        assert m.mention_type == "summary"

    def test_quoted_summary_with_spaces(self):
        result = parse_document_mentions('check @"Annual Financial Report 2025"')
        assert len(result) == 1
        assert result[0].name == "Annual Financial Report 2025"
        assert result[0].mention_type == "summary"

    # ── Single page ──────────────────────────────────────────────────

    def test_unquoted_single_page(self):
        result = parse_document_mentions("@report.pdf:5")
        assert len(result) == 1
        m = result[0]
        assert m.name == "report.pdf"
        assert m.mention_type == "page"
        assert m.page_number == 5

    def test_quoted_single_page(self):
        result = parse_document_mentions('@"My Report":5')
        assert len(result) == 1
        m = result[0]
        assert m.name == "My Report"
        assert m.mention_type == "page"
        assert m.page_number == 5

    # ── Page range ───────────────────────────────────────────────────

    def test_unquoted_page_range(self):
        result = parse_document_mentions("@report.pdf:1-10")
        assert len(result) == 1
        m = result[0]
        assert m.name == "report.pdf"
        assert m.mention_type == "page_range"
        assert m.start_page == 1
        assert m.end_page == 10

    def test_quoted_page_range(self):
        result = parse_document_mentions('@"My Report":1-10')
        assert len(result) == 1
        m = result[0]
        assert m.name == "My Report"
        assert m.mention_type == "page_range"
        assert m.start_page == 1
        assert m.end_page == 10

    def test_reversed_range_normalized(self):
        """When start > end, the parser should normalize to ascending order."""
        result = parse_document_mentions("@doc:10-5")
        assert len(result) == 1
        m = result[0]
        assert m.mention_type == "page_range"
        assert m.start_page == 5
        assert m.end_page == 10

    # ── Multiple mentions ────────────────────────────────────────────

    def test_multiple_mentions_mixed(self):
        text = 'Look at @report.pdf and @"My Doc":3 also @slides.pptx:1-5'
        result = parse_document_mentions(text)
        assert len(result) == 3

        assert result[0].name == "report.pdf"
        assert result[0].mention_type == "summary"

        assert result[1].name == "My Doc"
        assert result[1].mention_type == "page"
        assert result[1].page_number == 3

        assert result[2].name == "slides.pptx"
        assert result[2].mention_type == "page_range"
        assert result[2].start_page == 1
        assert result[2].end_page == 5

    def test_multiple_same_type(self):
        text = "@doc1.pdf @doc2.pdf @doc3.pdf"
        result = parse_document_mentions(text)
        assert len(result) == 3
        names = [m.name for m in result]
        assert names == ["doc1.pdf", "doc2.pdf", "doc3.pdf"]

    # ── Edge cases ───────────────────────────────────────────────────

    def test_mention_surrounded_by_text(self):
        result = parse_document_mentions("before @doc.pdf after")
        assert len(result) == 1
        assert result[0].name == "doc.pdf"

    def test_at_sign_alone_not_a_mention(self):
        """A lone @ followed by whitespace should not match."""
        result = parse_document_mentions("email me @ example.com")
        assert len(result) == 0


class TestAdditions:
    def test_an_email_address_is_not_a_mention(self):
        assert parse_document_mentions("mail alice@example.com about it") == []

    def test_trailing_punctuation_ends_the_name(self):
        result = parse_document_mentions("what does @report.pdf:4, say?")
        assert [(m.name, m.page_number) for m in result] == [("report.pdf", 4)]
