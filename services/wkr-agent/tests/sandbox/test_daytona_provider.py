"""Unit tests for DaytonaProvider.

The Daytona SDK client is mocked throughout — no network, no API key.

The interesting behaviour is state handling: a Daytona sandbox persists its
filesystem across stop/start, so a conversation should *resume* its existing
sandbox wherever possible and only fall back to creating a fresh (empty) one
when the old handle is genuinely unusable.
"""

from unittest.mock import MagicMock, patch

import pytest

from agent_worker.sandbox.daytona_provider import DaytonaProvider


def _make_mock_sandbox(
    sandbox_id: str = "dt-123",
    state: str = "started",
    conversation_id: str = "conv-1",
    user_id: str = "user-1",
):
    sb = MagicMock()
    sb.id = sandbox_id
    sb.state = state
    sb.labels = {"platform.conversation_id": conversation_id, "platform.user_id": user_id}
    sb.process.exec.return_value = MagicMock(exit_code=0, result="")
    return sb


@pytest.fixture
def provider():
    with patch("agent_worker.sandbox.daytona_provider.Daytona") as mock_client_cls:
        mock_client_cls.return_value = MagicMock()
        p = DaytonaProvider(
            api_key="dt-key",
            snapshot="platform-sandbox",
            auto_stop_minutes=20,
            auto_delete_minutes=1440,
        )
    return p


class TestConstruction:
    def test_requires_an_api_key(self):
        with pytest.raises(ValueError, match="DAYTONA_API_KEY"):
            DaytonaProvider(api_key="")

    def test_name(self, provider):
        assert provider.name == "daytona"


class TestResumeExisting:
    async def test_reuses_a_running_sandbox(self, provider):
        running = _make_mock_sandbox("dt-running", state="started")
        provider._client.get.return_value = running

        sb, sb_id = await provider.get_or_create_for_conversation(
            conversation_id="conv-1", sandbox_id="dt-running", user_id="user-1"
        )

        assert sb is running
        assert sb_id == "dt-running"
        provider._client.create.assert_not_called()
        running.start.assert_not_called()

    @pytest.mark.parametrize("state", ["stopped", "archived", "paused"])
    async def test_restarts_a_suspended_sandbox(self, provider, state):
        suspended = _make_mock_sandbox("dt-suspended", state=state)
        provider._client.get.return_value = suspended

        sb, sb_id = await provider.get_or_create_for_conversation(
            conversation_id="conv-1", sandbox_id="dt-suspended", user_id="user-1"
        )

        assert sb is suspended
        assert sb_id == "dt-suspended"
        suspended.start.assert_called_once()
        provider._client.create.assert_not_called()

    async def test_creates_new_when_sandbox_is_gone(self, provider):
        provider._client.get.side_effect = Exception("404 not found")
        fresh = _make_mock_sandbox("dt-fresh")
        provider._client.create.return_value = fresh

        _, sb_id = await provider.get_or_create_for_conversation(
            conversation_id="conv-1", sandbox_id="dt-dead", user_id="user-1"
        )

        assert sb_id == "dt-fresh"
        provider._client.create.assert_called_once()

    async def test_creates_new_when_state_is_terminal(self, provider):
        destroyed = _make_mock_sandbox("dt-destroyed", state="destroyed")
        provider._client.get.return_value = destroyed
        fresh = _make_mock_sandbox("dt-fresh")
        provider._client.create.return_value = fresh

        _, sb_id = await provider.get_or_create_for_conversation(
            conversation_id="conv-1", sandbox_id="dt-destroyed", user_id="user-1"
        )

        assert sb_id == "dt-fresh"
        destroyed.start.assert_not_called()

    async def test_creates_new_when_restart_fails(self, provider):
        stuck = _make_mock_sandbox("dt-stuck", state="stopped")
        stuck.start.side_effect = Exception("could not start")
        provider._client.get.return_value = stuck
        fresh = _make_mock_sandbox("dt-fresh")
        provider._client.create.return_value = fresh

        _, sb_id = await provider.get_or_create_for_conversation(
            conversation_id="conv-1", sandbox_id="dt-stuck", user_id="user-1"
        )

        assert sb_id == "dt-fresh"


class TestOwnership:
    """A stored id is only resumed for the conversation and user it was made for."""

    @pytest.mark.parametrize("labels", [{"conversation_id": "conv-other"}, {"user_id": "user-other"}])
    async def test_a_sandbox_labelled_for_someone_else_is_never_resumed(self, provider, labels):
        foreign = _make_mock_sandbox("dt-foreign", **labels)
        provider._client.get.return_value = foreign
        fresh = _make_mock_sandbox("dt-fresh")
        provider._client.create.return_value = fresh

        sb, sb_id = await provider.get_or_create_for_conversation(
            conversation_id="conv-1", sandbox_id="dt-foreign", user_id="user-1"
        )

        assert sb is fresh and sb_id == "dt-fresh"
        foreign.start.assert_not_called()

    async def test_an_unlabelled_sandbox_is_never_resumed(self, provider):
        bare = _make_mock_sandbox("dt-bare")
        bare.labels = {}
        provider._client.get.return_value = bare
        provider._client.create.return_value = _make_mock_sandbox("dt-fresh")
        _, sb_id = await provider.get_or_create_for_conversation("conv-1", "dt-bare", "user-1")
        assert sb_id == "dt-fresh"

    async def test_new_sandboxes_are_labelled_for_their_conversation(self, provider):
        provider._client.create.return_value = _make_mock_sandbox("dt-new")
        await provider.get_or_create_for_conversation("conv-9", None, "user-9")
        params = provider._client.create.call_args.args[0]
        assert params.labels == {"platform.conversation_id": "conv-9", "platform.user_id": "user-9"}

    async def test_cleanup_refuses_a_sandbox_of_another_conversation(self, provider):
        other = _make_mock_sandbox("dt-other", conversation_id="conv-other")
        provider._client.get.return_value = other
        await provider.kill_sandbox("dt-other", conversation_id="conv-1")
        other.delete.assert_not_called()
        await provider.kill_sandbox("dt-other", conversation_id="conv-other")
        other.delete.assert_called_once()


class TestCreate:
    async def test_creates_from_snapshot_with_labels_and_intervals(self, provider):
        fresh = _make_mock_sandbox("dt-new")
        provider._client.create.return_value = fresh

        _, sb_id = await provider.get_or_create_for_conversation(
            conversation_id="conv-abc", sandbox_id=None, user_id="user-xyz"
        )

        assert sb_id == "dt-new"
        params = provider._client.create.call_args[0][0]
        assert params.snapshot == "platform-sandbox"
        assert params.labels["platform.conversation_id"] == "conv-abc"
        assert params.labels["platform.user_id"] == "user-xyz"
        assert params.auto_stop_interval == 20
        assert params.auto_delete_interval == 1440

    async def test_creates_from_image_when_no_snapshot_configured(self):
        with patch("agent_worker.sandbox.daytona_provider.Daytona") as cls:
            cls.return_value = MagicMock()
            p = DaytonaProvider(api_key="k", image="platform-sandbox:dev", cpu=2, memory_gb=4)
        p._client.create.return_value = _make_mock_sandbox("dt-img")

        await p.get_or_create_for_conversation(
            conversation_id="conv-1", sandbox_id=None, user_id="user-1"
        )

        params = p._client.create.call_args[0][0]
        assert params.image == "platform-sandbox:dev"
        assert params.resources.cpu == 2
        assert params.resources.memory == 4

    async def test_prepares_well_known_directories(self, provider):
        fresh = _make_mock_sandbox("dt-new")
        provider._client.create.return_value = fresh

        await provider.get_or_create_for_conversation(
            conversation_id="conv-1", sandbox_id=None, user_id="user-1"
        )

        script = fresh.process.exec.call_args[0][0]
        for path in ("/workspace/uploads", "/workspace/outputs", "/skills"):
            assert path in script
        # Falls back to sudo because /skills sits at the filesystem root.
        assert "sudo" in script

    async def test_directory_prep_failure_does_not_block(self, provider):
        fresh = _make_mock_sandbox("dt-new")
        fresh.process.exec.side_effect = Exception("no shell")
        provider._client.create.return_value = fresh

        _, sb_id = await provider.get_or_create_for_conversation(
            conversation_id="conv-1", sandbox_id=None, user_id="user-1"
        )

        assert sb_id == "dt-new"


class TestKillSandbox:
    async def test_deletes_the_sandbox(self, provider):
        doomed = _make_mock_sandbox("dt-doomed")
        provider._client.get.return_value = doomed

        await provider.kill_sandbox("dt-doomed")

        doomed.delete.assert_called_once()

    async def test_already_gone_is_not_an_error(self, provider):
        provider._client.get.side_effect = Exception("404 not found")
        await provider.kill_sandbox("dt-gone")

    async def test_delete_failure_does_not_raise(self, provider):
        doomed = _make_mock_sandbox("dt-doomed")
        doomed.delete.side_effect = Exception("conflict")
        provider._client.get.return_value = doomed

        await provider.kill_sandbox("dt-doomed")


class TestCreateBackend:
    def test_returns_the_platform_daytona_backend(self, provider):
        from agent_worker.sandbox.daytona_backend import PlatformDaytonaSandbox

        backend = provider.create_backend(_make_mock_sandbox("dt-1"), "dt-1")

        assert isinstance(backend, PlatformDaytonaSandbox)
        assert backend.id == "dt-1"
