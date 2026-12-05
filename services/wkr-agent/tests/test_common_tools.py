"""get_current_time / get_user_info read only what the user consented to share."""

from types import SimpleNamespace

from agent_worker.tools.common_utils import get_current_time, get_user_info
from agent_worker.user_context import UserContext


def _rt(**ctx):
    return SimpleNamespace(context=UserContext(user_id="u", **ctx))


async def test_time_in_users_zone_names_zone_and_offset():
    out = await get_current_time.coroutine(runtime=_rt(timezone="Asia/Ho_Chi_Minh"))
    assert "Asia/Ho_Chi_Minh (UTC+07:00)." in out
    assert out.split()[0] in ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")


async def test_time_lists_the_coming_week_by_weekday():
    out = await get_current_time.coroutine(runtime=_rt(timezone="Asia/Ho_Chi_Minh"))
    days = out.split("Coming days: ")[1].rstrip(".").split(", ")
    assert len(days) == 7 and len({d[:3] for d in days}) == 7  # each weekday once


async def test_time_falls_back_to_offset_then_utc_with_hint():
    assert "-0500. Coming days:" in await get_current_time.coroutine(runtime=_rt(utc_offset_minutes=-300))
    out = await get_current_time.coroutine(runtime=_rt())
    assert "UTC." in out and "Settings" in out


async def test_unknown_zone_does_not_crash():
    out = await get_current_time.coroutine(runtime=_rt(timezone="Mars/Olympus"))
    assert "UTC." in out


async def test_user_info_only_reports_shared_fields():
    assert await get_user_info.coroutine(runtime=_rt(country="VN", city="Hanoi")) == "Country: VN, City: Hanoi"
    assert "No location information" in await get_user_info.coroutine(runtime=_rt())
