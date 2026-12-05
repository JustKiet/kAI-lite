"""The shell ops the Daytona backend inherits (ported from agensus).

agensus ran these against two backends to keep them observably identical;
only Daytona is carried over, so the parametrisation has one entry. A future
second provider adds itself to BACKEND_FACTORIES.
"""

from unittest.mock import MagicMock

import pytest

from agent_worker.sandbox.daytona_backend import PlatformDaytonaSandbox
from agent_worker.sandbox.shell_ops import glob_pattern_to_find_args


class _RecordingBackend:
    """Captures the shell command an op issues and replays canned output."""

    def __init__(self, backend, output: str = "", exit_code: int = 0):
        self.backend = backend
        self.commands: list[str] = []
        self._output = output
        self._exit_code = exit_code
        backend.execute = self._execute  # type: ignore[method-assign]

    def _execute(self, command: str, *, timeout: int | None = None):
        self.commands.append(command)
        return MagicMock(output=self._output, exit_code=self._exit_code)


def _daytona() -> PlatformDaytonaSandbox:
    return PlatformDaytonaSandbox(MagicMock(), sandbox_id="dt-1")


BACKEND_FACTORIES = [
    pytest.param(_daytona, id="daytona"),
]


@pytest.mark.parametrize("make_backend", BACKEND_FACTORIES)
class TestListing:
    def test_ls_parses_find_output(self, make_backend):
        rec = _RecordingBackend(
            make_backend(), output="/app/main.py\tf\n/app/sub\td\n"
        )

        result = rec.backend.ls("/app")

        assert [e["path"] for e in result.entries] == ["/app/main.py", "/app/sub"]
        assert [e["is_dir"] for e in result.entries] == [False, True]

    def test_ls_on_empty_dir_returns_no_entries(self, make_backend):
        rec = _RecordingBackend(make_backend(), output="   \n")
        assert rec.backend.ls("/empty").entries == []

    def test_ls_strips_trailing_slash(self, make_backend):
        rec = _RecordingBackend(make_backend())
        rec.backend.ls("/skills/")
        assert "/skills'" in rec.commands[0] or "/skills " in rec.commands[0]
        assert "/skills/'" not in rec.commands[0]


@pytest.mark.parametrize("make_backend", BACKEND_FACTORIES)
class TestGlob:
    def test_returns_absolute_paths(self, make_backend):
        """deepagents >= 0.7 matches filesystem deny rules against glob output,
        and those rules only match absolute paths."""
        rec = _RecordingBackend(make_backend())

        rec.backend.glob("*.py", "/app")

        # `%p` is find's absolute path; `%P` is the relative one.
        assert "%p" in rec.commands[0]
        assert "%P" not in rec.commands[0]

    def test_parses_matches(self, make_backend):
        rec = _RecordingBackend(
            make_backend(), output="/app/main.py\tf\n/app/utils.py\tf\n"
        )

        result = rec.backend.glob("*.py", "/app")

        assert [m["path"] for m in result.matches] == [
            "/app/main.py",
            "/app/utils.py",
        ]

    def test_non_recursive_pattern_limits_depth(self, make_backend):
        rec = _RecordingBackend(make_backend())
        rec.backend.glob("*.py", "/app")
        assert "-maxdepth 1" in rec.commands[0]

    def test_recursive_pattern_is_unbounded(self, make_backend):
        rec = _RecordingBackend(make_backend())
        rec.backend.glob("**/*.py", "/app")
        assert "-maxdepth" not in rec.commands[0]

    def test_defaults_to_filesystem_root(self, make_backend):
        """deepagents 0.7 changed the signature to `path: str | None = None`."""
        rec = _RecordingBackend(make_backend())
        rec.backend.glob("*.py")
        assert rec.commands  # did not raise on the None path


@pytest.mark.parametrize("make_backend", BACKEND_FACTORIES)
class TestOutputCap:
    def test_caps_and_flags_truncation(self, make_backend):
        backend = make_backend()
        backend._max_output_bytes = 100

        output, truncated = backend._apply_output_cap("y" * 500)

        assert truncated is True
        assert "output truncated" in output
        assert len(output) < 500

    def test_short_output_is_untouched(self, make_backend):
        backend = make_backend()
        backend._max_output_bytes = 100

        output, truncated = backend._apply_output_cap("short")

        assert (output, truncated) == ("short", False)


@pytest.mark.parametrize("make_backend", BACKEND_FACTORIES)
class TestBinaryRead:
    def test_binary_read_returns_base64(self, make_backend):
        """`download_files` hands back raw bytes; `read` must base64-*encode*
        them to honour the `encoding="base64"` it reports."""
        backend = make_backend()
        backend.download_files = MagicMock(  # type: ignore[method-assign]
            return_value=[MagicMock(error=None, content=b"\x89PNG\r\n")]
        )

        result = backend.read("/workspace/outputs/chart.png")

        assert result.error is None
        assert result.file_data["encoding"] == "base64"
        import base64

        assert base64.b64decode(result.file_data["content"]) == b"\x89PNG\r\n"

    def test_falls_back_to_shell_base64(self, make_backend):
        backend = make_backend()
        backend.download_files = MagicMock(  # type: ignore[method-assign]
            return_value=[MagicMock(error="file_not_found", content=None)]
        )
        rec = _RecordingBackend(backend, output="aGVsbG8=", exit_code=0)

        result = rec.backend.read("/workspace/outputs/chart.png")

        assert result.file_data["content"] == "aGVsbG8="
        assert "base64 -w0" in rec.commands[0]

    def test_restores_the_output_cap_after_a_binary_read(self, make_backend):
        backend = make_backend()
        backend._max_output_bytes = 1000
        backend.download_files = MagicMock(  # type: ignore[method-assign]
            return_value=[MagicMock(error="file_not_found", content=None)]
        )
        _RecordingBackend(backend, output="aGVsbG8=", exit_code=0)

        backend.read("/workspace/outputs/chart.png")

        assert backend._max_output_bytes == 1000

    def test_unreadable_binary_reports_an_error(self, make_backend):
        backend = make_backend()
        backend.download_files = MagicMock(  # type: ignore[method-assign]
            return_value=[MagicMock(error="file_not_found", content=None)]
        )
        _RecordingBackend(backend, output="", exit_code=1)

        result = backend.read("/workspace/outputs/chart.png")

        assert result.file_data is None
        assert "could not be read" in (result.error or "")


class TestGlobPatternConversion:
    @pytest.mark.parametrize(
        ("base", "pattern", "expected"),
        [
            ("/app", "**/*.py", ("/app", "*.py", None)),
            ("/app", "*.py", ("/app", "*.py", 1)),
            ("/app", "src/**/*.py", ("/app/src", "*.py", None)),
            ("/app", "src/sub/*.py", ("/app/src/sub", "*.py", 1)),
            # A trailing slash on the base only gets stripped when a prefix is
            # joined onto it. `find /app/ …` behaves the same as `find /app …`,
            # so the passthrough is harmless.
            ("/app/", "*.md", ("/app/", "*.md", 1)),
            ("/app/", "src/*.md", ("/app/src", "*.md", 1)),
        ],
    )
    def test_conversion(self, base, pattern, expected):
        assert glob_pattern_to_find_args(base, pattern) == expected
