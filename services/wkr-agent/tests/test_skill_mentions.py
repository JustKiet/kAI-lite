"""The /<skill_name> parser (ported from agensus test_skill_mention_parser.py)."""

from agent_worker.context.injection import parse_skill_mentions


class TestSkillMentionPositive:
    def test_simple_slash_at_start(self):
        mentions = parse_skill_mentions("/web-research help me")
        assert len(mentions) == 1
        assert mentions[0] == "web-research"

    def test_slash_in_middle_of_sentence(self):
        mentions = parse_skill_mentions("Help me using /excel-helper to do this")
        assert len(mentions) == 1
        assert mentions[0] == "excel-helper"

    def test_slash_at_end_of_sentence(self):
        mentions = parse_skill_mentions("Run this with /data-tool.")
        assert len(mentions) == 1
        assert mentions[0] == "data-tool"

    def test_multiple_distinct_skills(self):
        mentions = parse_skill_mentions("Use /skill-a and then /skill-b")
        assert len(mentions) == 2
        names = mentions
        assert "skill-a" in names
        assert "skill-b" in names

    def test_deduplicates_repeated_skill(self):
        mentions = parse_skill_mentions("/web-search and again /web-search")
        assert len(mentions) == 1
        assert mentions[0] == "web-search"

    def test_followed_by_punctuation(self):
        for punct in [",", ";", ":", "!", "?", "."]:
            mentions = parse_skill_mentions(f"Use /my-skill{punct} please")
            assert len(mentions) == 1, f"Failed for punctuation: {punct!r}"
            assert mentions[0] == "my-skill"

    def test_single_char_name_rejected(self):
        # min slug length is 2 chars (head + tail anchors in regex)
        mentions = parse_skill_mentions("/a help")
        assert mentions == []

    def test_digits_in_name(self):
        mentions = parse_skill_mentions("Use /v2-api here")
        assert len(mentions) == 1
        assert mentions[0] == "v2-api"


class TestSkillMentionNegative:
    def test_https_url_not_matched(self):
        mentions = parse_skill_mentions("Check https://example.com/foo")
        assert mentions == []

    def test_http_url_not_matched(self):
        mentions = parse_skill_mentions("http://server/path/to/page")
        assert mentions == []

    def test_path_segment_not_matched(self):
        mentions = parse_skill_mentions("/usr/local/bin/foo")
        assert mentions == []

    def test_division_in_code_not_matched(self):
        mentions = parse_skill_mentions("calculate x/y with /skill-name")
        # The /y after x/ should NOT match (preceded by word char via lookbehind)
        # but /skill-name should still match
        names = mentions
        assert "skill-name" in names
        # `y` would be too short anyway, so this also tests min length
        assert "y" not in names

    def test_uppercase_not_matched(self):
        mentions = parse_skill_mentions("/MySkill help")
        assert mentions == []

    def test_underscore_not_matched(self):
        # Slug regex uses hyphens, not underscores
        mentions = parse_skill_mentions("/my_skill help")
        assert mentions == []

    def test_empty_string(self):
        assert parse_skill_mentions("") == []

    def test_just_slash(self):
        assert parse_skill_mentions("/") == []

    def test_starts_with_hyphen_rejected(self):
        mentions = parse_skill_mentions("/-bad-name help")
        assert mentions == []

    def test_ends_with_hyphen_rejected(self):
        # The regex requires head AND tail be alphanumeric, so /bad-
        # would need at least one more char after the dash
        mentions = parse_skill_mentions("/bad- help")
        # /bad would match (3 chars, head+middle+tail), the trailing - is separate
        # Actually: `bad-` has trailing hyphen so doesn't match the strict regex
        # but `bad` followed by `-` and then ` ` — the regex requires terminal char
        # in the lookahead, and `-` is not in {space, ., ,, ;, :, !, ?, EOL}
        # So this should NOT match.
        assert mentions == []
