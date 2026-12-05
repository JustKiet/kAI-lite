"""Unit tests for PlatformDaytonaSandbox.

Covers what this subclass adds on top of `langchain_daytona.DaytonaSandbox`:
output capping, stderr re-framing, and timeout clamping. The Daytona SDK's
session-based execute path is mocked.
"""

from unittest.mock import MagicMock

from agent_worker.sandbox.daytona_backend import PlatformDaytonaSandbox


def _make_mock_sandbox(
    sandbox_id: str = "dt-1",
    stdout: str = "",
    stderr: str | None = None,
    exit_code: int = 0,
) -> MagicMock:
    """Mock the Daytona session-exec flow DaytonaSandbox.execute drives."""
    sb = MagicMock()
    sb.id = sandbox_id
    sb.process.execute_session_command.return_value = MagicMock(cmd_id="cmd-1")
    sb.process.get_session_command.return_value = MagicMock(exit_code=exit_code)
    sb.process.get_session_command_logs.return_value = MagicMock(
        stdout=stdout, stderr=stderr
    )
    return sb


class TestInit:
    def test_id_from_explicit_param(self):
        backend = PlatformDaytonaSandbox(_make_mock_sandbox("dt-x"), sandbox_id="custom")
        assert backend.id == "custom"

    def test_id_falls_back_to_sandbox_attr(self):
        backend = PlatformDaytonaSandbox(_make_mock_sandbox("dt-x"))
        assert backend.id == "dt-x"


class TestExecute:
    def test_returns_stdout(self):
        sb = _make_mock_sandbox(stdout="hello")
        backend = PlatformDaytonaSandbox(sb, sandbox_id="dt-1")

        result = backend.execute("echo hello")

        assert result.output == "hello"
        assert result.exit_code == 0
        assert result.truncated is False

    def test_stderr_is_appended_without_the_xml_wrapper(self):
        """DaytonaSandbox frames stderr as `<stderr>…</stderr>`.

        The OpenSandbox backend appends it as a plain newline-separated
        suffix, and callers that parse `execute` output (notably
        `display_media`'s `base64 -w0` fallback read) were written against
        that form. Normalising here keeps a provider switch invisible.
        """
        sb = _make_mock_sandbox(stdout="data", stderr="a warning")
        backend = PlatformDaytonaSandbox(sb, sandbox_id="dt-1")

        result = backend.execute("some-cmd")

        assert result.output == "data\na warning"
        assert "<stderr>" not in result.output

    def test_empty_stderr_adds_nothing(self):
        sb = _make_mock_sandbox(stdout="data", stderr="   ")
        backend = PlatformDaytonaSandbox(sb, sandbox_id="dt-1")

        assert backend.execute("some-cmd").output == "data"

    def test_truncates_large_output(self):
        """DaytonaSandbox applies no cap at all; the mixin restores one."""
        sb = _make_mock_sandbox(stdout="x" * 5000)
        backend = PlatformDaytonaSandbox(sb, sandbox_id="dt-1", max_output_bytes=1000)

        result = backend.execute("cat big-file")

        assert result.truncated is True
        assert len(result.output) < 5000
        assert "output truncated" in result.output

    def test_timeout_is_clamped_to_execute_timeout(self):
        sb = _make_mock_sandbox(stdout="ok")
        backend = PlatformDaytonaSandbox(sb, sandbox_id="dt-1", execute_timeout=30)

        backend.execute("sleep 600", timeout=600)

        _, kwargs = sb.process.execute_session_command.call_args
        assert kwargs["timeout"] == 30

    def test_command_runs_in_a_subshell(self):
        """A bare `exit N` would otherwise kill the Daytona session's own
        shell, so no exit code is ever recorded and the SDK polls to its
        timeout — turning an instant command into a 180s exit-124."""
        sb = _make_mock_sandbox(stdout="ok")
        backend = PlatformDaytonaSandbox(sb, sandbox_id="dt-1")

        backend.execute("exit 3")

        sent = sb.process.execute_session_command.call_args[0][1].command
        assert sent == "sh -c 'exit 3'"

    def test_subshell_wrapping_quotes_safely(self):
        sb = _make_mock_sandbox(stdout="ok")
        backend = PlatformDaytonaSandbox(sb, sandbox_id="dt-1")

        backend.execute("""python3 -c "print('hi')" """.strip())

        sent = sb.process.execute_session_command.call_args[0][1].command
        assert sent.startswith("sh -c ")
        # The inner single quotes must survive intact.
        assert "print(" in sent

    def test_default_timeout_is_used_when_unspecified(self):
        sb = _make_mock_sandbox(stdout="ok")
        backend = PlatformDaytonaSandbox(sb, sandbox_id="dt-1", execute_timeout=45)

        backend.execute("echo hi")

        _, kwargs = sb.process.execute_session_command.call_args
        assert kwargs["timeout"] == 45


class TestFileOps:
    def test_upload_files_delegates_to_the_sdk(self):
        sb = _make_mock_sandbox()
        backend = PlatformDaytonaSandbox(sb, sandbox_id="dt-1")

        responses = backend.upload_files([("/workspace/a.txt", b"hello")])

        assert [r.error for r in responses] == [None]
        sb.fs.upload_files.assert_called_once()

    def test_upload_rejects_relative_paths(self):
        sb = _make_mock_sandbox()
        backend = PlatformDaytonaSandbox(sb, sandbox_id="dt-1")

        responses = backend.upload_files([("relative.txt", b"hello")])

        assert responses[0].error == "invalid_path"

    def test_download_files_maps_content(self):
        sb = _make_mock_sandbox()
        sb.fs.download_files.return_value = [
            MagicMock(source="/workspace/a.txt", result=b"hello")
        ]
        backend = PlatformDaytonaSandbox(sb, sandbox_id="dt-1")

        responses = backend.download_files(["/workspace/a.txt"])

        assert responses[0].content == b"hello"
        assert responses[0].error is None

    def test_download_missing_file_reports_not_found(self):
        sb = _make_mock_sandbox()
        sb.fs.download_files.return_value = [
            MagicMock(source="/workspace/missing.txt", result=None)
        ]
        backend = PlatformDaytonaSandbox(sb, sandbox_id="dt-1")

        responses = backend.download_files(["/workspace/missing.txt"])

        assert responses[0].error == "file_not_found"


class TestLifecycleSurface:
    """`close`/`kill` exist on both backends so they stay interchangeable."""

    def test_close_is_a_noop(self):
        sb = _make_mock_sandbox()
        backend = PlatformDaytonaSandbox(sb, sandbox_id="dt-1")

        backend.close()

        sb.delete.assert_not_called()

    def test_kill_deletes_the_sandbox(self):
        sb = _make_mock_sandbox()
        backend = PlatformDaytonaSandbox(sb, sandbox_id="dt-1")

        backend.kill()

        sb.delete.assert_called_once()

    def test_kill_swallows_failures(self):
        sb = _make_mock_sandbox()
        sb.delete.side_effect = Exception("gone")
        backend = PlatformDaytonaSandbox(sb, sandbox_id="dt-1")

        backend.kill()  # must not raise
