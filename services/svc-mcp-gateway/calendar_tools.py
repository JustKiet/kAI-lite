from collections.abc import Callable
from typing import Annotated, Any
from urllib.parse import quote

import httpx
from fastmcp.exceptions import ToolError
from fastmcp.tools.function_tool import FunctionTool
from pydantic import Field

from identity import HEADER, Identity

JSON = dict[str, Any]
Time = Annotated[str, Field(description="ISO 8601 time with a UTC offset.")]
Zone = Annotated[str, Field(description="IANA timezone, such as Europe/Berlin.")]
EventID = Annotated[str, Field(description="Event ID. Use the series master ID for recurrence operations.")]
OriginalStart = Annotated[str, Field(description="Exact recurrence_original_start from get_unified_events.")]


class CalendarClient:
    def __init__(self, url: str, identity: Identity) -> None:
        self.url = url.rstrip("/") + "/internal/calendar"
        self.identity = identity

    async def request(self, user: str, method: str, path: str, *, params=None, body=None) -> JSON:
        headers = {HEADER: self.identity.mint("svc-mcp-gateway", user)}
        try:
            async with httpx.AsyncClient(timeout=30, trust_env=False) as client:
                response = await client.request(method, self.url + path, headers=headers, params=params, json=body)
        except httpx.RequestError:
            raise ToolError("Could not reach Calendar") from None
        try:
            data = response.json()
        except ValueError:
            raise ToolError("Calendar returned an invalid response") from None
        if response.is_error or response.is_redirect:
            detail = data.get("detail") if isinstance(data, dict) and response.status_code < 500 else None
            raise ToolError(detail[:1024] if isinstance(detail, str) else "Calendar request failed")
        return data


def event_path(event_id: str) -> str:
    # Migrated events can have non-UUID IDs. Keep the value in one path segment.
    if event_id in ("", ".", "..") or any(char in event_id for char in "/\\"):
        raise ToolError("Invalid event ID")
    return f"/events/{quote(event_id, safe='')}"


def present(**values) -> JSON:
    return {key: value for key, value in values.items() if value is not None}


def patch_times(start_time, end_time, timezone, *, keep_zone=False, **fields) -> JSON:
    zone = timezone if keep_zone or start_time is not None or end_time is not None else None
    return present(start_time=start_time, end_time=end_time, start_timezone=zone, end_timezone=zone, **fields)


def calendar_tools(client: CalendarClient, acting_user: Callable[[], str]) -> tuple[FunctionTool, ...]:
    async def list_calendars() -> list[JSON]:
        """List the current user's calendars, including their timezones and visibility."""
        return (await client.request(acting_user(), "GET", "/calendars"))["calendars"]

    async def get_unified_events(start_after: Time, end_before: Time) -> list[JSON]:
        """List occurrences across visible calendars. Use recurrence_original_start when editing an occurrence."""
        return (await client.request(acting_user(), "GET", "/events/unified",
                                     params={"start_after": start_after, "end_before": end_before}))["events"]

    async def list_events(calendar_id: str, start_after: Time | None = None, end_before: Time | None = None) -> list[JSON]:
        """List events in a calendar. Recurring events appear as series masters."""
        params = present(calendar_id=calendar_id, start_after=start_after, end_before=end_before)
        return (await client.request(acting_user(), "GET", "/events", params=params))["events"]

    async def get_event_detail(event_id: EventID) -> JSON:
        """Get an event with its attendees."""
        return await client.request(acting_user(), "GET", event_path(event_id))

    async def create_event(title: str, start_time: Time, end_time: Time, calendar_id: str | None = None,
                           timezone: Zone | None = None, description: str | None = None, location: str | None = None,
                           is_all_day: bool = False, recurrence_rule: str | None = None,
                           attendee_emails: list[str] | None = None, color: str | None = None) -> JSON:
        """Create an event. When calendar_id is omitted, use or create the primary calendar."""
        body = present(title=title, start_time=start_time, end_time=end_time, calendar_id=calendar_id,
                       timezone=timezone, description=description, location=location, is_all_day=is_all_day,
                       recurrence_rule=recurrence_rule, attendee_emails=attendee_emails, color=color)
        return await client.request(acting_user(), "POST", "/events/with-defaults", body=body)

    async def create_recurring_event(title: str, start_time: Time, end_time: Time, calendar_id: str | None = None,
                                     timezone: Zone | None = None, description: str | None = None,
                                     location: str | None = None, is_all_day: bool = False,
                                     recurrence_rule: str | None = None, attendee_emails: list[str] | None = None,
                                     color: str | None = None, frequency: str | None = None,
                                     interval: int | None = None, by_weekday: list[str] | None = None,
                                     by_month_day: list[int] | None = None, until: Time | None = None,
                                     count: int | None = None) -> JSON:
        """Create a recurring event using DAILY, WEEKLY, MONTHLY, or YEARLY frequency or an RFC 5545 rule."""
        body = present(title=title, start_time=start_time, end_time=end_time, calendar_id=calendar_id,
                       timezone=timezone, description=description, location=location, is_all_day=is_all_day,
                       recurrence_rule=recurrence_rule, attendee_emails=attendee_emails, color=color,
                       frequency=frequency, interval=interval, by_weekday=by_weekday, by_month_day=by_month_day,
                       until=until, count=count)
        return await client.request(acting_user(), "POST", "/events/recurring", body=body)

    async def update_event(event_id: EventID, title: str | None = None, description: str | None = None,
                           location: str | None = None, start_time: Time | None = None, end_time: Time | None = None,
                           timezone: Zone | None = None, is_all_day: bool | None = None,
                           color: str | None = None, recurrence_rule: str | None = None) -> JSON:
        """Update an event or the master of a recurring series. An empty color restores the calendar color."""
        body = patch_times(start_time, end_time, timezone, title=title, description=description, location=location,
                           is_all_day=is_all_day, color=color, recurrence_rule=recurrence_rule)
        return await client.request(acting_user(), "PATCH", event_path(event_id), body=body)

    async def delete_event(event_id: EventID) -> JSON:
        """Delete an event or an entire recurring series."""
        return await client.request(acting_user(), "POST", event_path(event_id) + "/remove", body={})

    async def add_attendees(event_id: EventID, emails: list[str]) -> list[JSON]:
        """Add email addresses as attendees of an event."""
        attendees = [{"email": email} for email in emails]
        result = await client.request(acting_user(), "POST", event_path(event_id) + "/attendees", body=attendees)
        return result["attendees"]

    async def cancel_recurring_instance(event_id: EventID, original_start: OriginalStart) -> JSON:
        """Cancel one occurrence by its original start time."""
        return await client.request(acting_user(), "POST", event_path(event_id) + "/cancel-occurrence",
                                    body={"original_start": original_start})

    async def modify_recurring_instance(event_id: EventID, original_start: OriginalStart, title: str | None = None,
                                        description: str | None = None, location: str | None = None,
                                        start_time: Time | None = None, end_time: Time | None = None,
                                        timezone: Zone | None = None) -> JSON:
        """Edit one occurrence by its original start time."""
        body = patch_times(start_time, end_time, timezone, original_start=original_start,
                           title=title, description=description, location=location)
        return await client.request(acting_user(), "POST", event_path(event_id) + "/modify-instance", body=body)

    async def split_event_series(event_id: EventID, split_at: OriginalStart, title: str | None = None,
                                 description: str | None = None, location: str | None = None,
                                 start_time: Time | None = None, end_time: Time | None = None,
                                 timezone: Zone | None = None, new_rrule: str | None = None) -> JSON:
        """Edit a series from the selected occurrence. Keep its remaining end unless a new rule supplies one."""
        body = patch_times(start_time, end_time, timezone, keep_zone=True, split_at=split_at,
                           title=title, description=description, location=location, new_rrule=new_rrule)
        return await client.request(acting_user(), "POST", event_path(event_id) + "/split-series", body=body)

    async def delete_this_and_following(event_id: EventID, split_at: OriginalStart) -> JSON:
        """Remove an occurrence and every following occurrence of its series."""
        return await client.request(acting_user(), "POST", event_path(event_id) + "/truncate-series",
                                    body={"split_at": split_at})

    return tuple(FunctionTool.from_function(fn) for fn in (
        list_calendars, get_unified_events, list_events, get_event_detail, create_event, create_recurring_event,
        update_event, delete_event, add_attendees, cancel_recurring_instance, modify_recurring_instance,
        split_event_series, delete_this_and_following,
    ))
