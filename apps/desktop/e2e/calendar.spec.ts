import { expect, test, type Locator, type Page } from '@playwright/test';
import { calendarFixture, calendarRequests, type CalendarFixtureOptions, type RecordedRequest } from './calendar-fixture';
import { settled } from './motion';

// Friday 9 October 2026, 10:42 in Ho Chi Minh City: the week of 5 to 11 October, and "now" is in it.
test.use({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Ho_Chi_Minh', locale: 'en-GB' });

async function openCalendar(page: Page, path = 'week/2026-10-09', options: CalendarFixtureOptions = {}, colorScheme: 'light' | 'dark' = 'light') {
  await page.clock.setFixedTime(new Date('2026-10-09T10:42:00+07:00'));
  await page.emulateMedia({ colorScheme });
  await calendarFixture(page, options);
  await page.goto(`/#/calendar/${path}`);
  await page.getByRole('button', { name: 'Sign in with your browser' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
}

const writes = async (page: Page): Promise<RecordedRequest[]> => (await calendarRequests(page)).filter((request) => request.method !== 'GET');
const occurrenceRequests = async (page: Page) => (await calendarRequests(page)).filter((request) => request.path === '/calendar/events/unified');
/** The screen can run a step ahead of the request that follows it, so a write is awaited, not read once. */
const write = (page: Page, index = 0) => expect.poll(async () => (await writes(page)).at(index), { message: 'the calendar service to receive the write' });
const latestRange = (page: Page) => expect.poll(async () => (await occurrenceRequests(page)).at(-1)?.query, { message: 'the events of the new range to be requested' });
/** Astryx radios and checkboxes draw their own control over the input: people click the label text, so do we. */
const choose = (scope: Locator | Page, text: string) => scope.getByText(text, { exact: true }).click();
/** A dialog says what went wrong twice: in the field, and in the live region that reads it out. Either is the message. */
const said = (scope: Locator | Page, text: string) => scope.getByText(text).first();
/** An event is a card whose accessible name sits on a one-pixel button under its text: click the card, as a person does. */
const openEvent = (page: Page, name: string | RegExp) => page.locator('[data-event]').filter({ has: page.getByRole('button', { name }) }).first().click();
/** WCAG contrast of every piece of event text against what it is drawn on: its own tint, blended with the column or cell under it. */
const eventContrast = (page: Page) => page.evaluate(() => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  // Any CSS colour (color-mix, light-dark, oklch) comes out as plain RGBA once the browser has painted it.
  const rgba = (css: string): number[] => {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = '#000';
    context.fillStyle = css;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = (top: number[], below: number[]) => {
    const alpha = top[3] + below[3] * (1 - top[3]);
    return [0, 1, 2].map((i) => (top[i] * top[3] + below[i] * below[3] * (1 - top[3])) / (alpha || 1)).concat(alpha);
  };
  const luminance = ([r, g, b]: number[]) => {
    const linear = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  };
  const backdrop = (element: Element) => {
    const chain: Element[] = [];
    for (let node: Element | null = element; node; node = node.parentElement) chain.unshift(node);
    return chain.reduce((colour, node) => {
      const own = rgba(getComputedStyle(node).backgroundColor);
      return own[3] > 0 ? over(own, colour) : colour;
    }, [255, 255, 255, 1]);
  };
  const ratios: { text: string; ratio: number }[] = [];
  for (const card of document.querySelectorAll('[data-event]')) {
    const ground = backdrop(card);
    for (const node of card.querySelectorAll('*')) {
      if (node.children.length > 0 || !node.textContent?.trim()) continue;
      const style = getComputedStyle(node);
      const [r, g, b, a] = rgba(style.color);
      const ink = over([r, g, b, a * Number(style.opacity)], ground);
      const [light, dark] = [luminance(ink), luminance(ground)].sort((x, y) => y - x);
      ratios.push({ text: node.textContent.trim(), ratio: (light + 0.05) / (dark + 0.05) });
    }
  }
  return ratios;
});
const viewerZone = (page: Page) => page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);

test('offers to set up a calendar when there is none, then shows it', async ({ page }) => {
  await openCalendar(page, 'week/2026-10-09', { empty: true });
  await expect(page.getByRole('heading', { name: 'Set up your calendar' })).toBeVisible();
  await expect(page.getByTestId('time-grid')).toHaveCount(0);

  await page.getByRole('button', { name: 'Set up calendar' }).click();
  await expect(page.getByTestId('time-grid')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Personal' })).toBeChecked();
  await expect(page.getByRole('button', { name: /^Run club, Sat 10 Oct/ })).toBeVisible();

  await write(page).toMatchObject({ method: 'POST', path: '/calendar/setup', body: { timezone: await viewerZone(page) } });
});

test('shows an error with a retry when the calendars cannot be loaded', async ({ page }) => {
  await openCalendar(page, 'week/2026-10-09', { failCalendars: true });
  await expect(page.getByText('Couldn’t load your calendar.')).toBeVisible();
  await page.evaluate(() => { (window as unknown as { __calendar: { failCalendars: boolean } }).__calendar.failCalendars = false; });
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('time-grid')).toBeVisible();
});

test('keeps the grid and offers a retry when only the events fail', async ({ page }) => {
  await openCalendar(page, 'week/2026-10-09', { failEvents: true });
  const banner = page.getByText('Couldn’t load events for this range.');
  await expect(banner).toBeVisible();
  await expect(page.getByTestId('time-grid')).toBeVisible();
  await page.evaluate(() => { (window as unknown as { __calendar: { failEvents: boolean } }).__calendar.failEvents = false; });
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(banner).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Weekly review, Fri 9 Oct/ })).toBeVisible();
});

for (const colorScheme of ['light', 'dark'] as const) test(`draws the week with its events, an all-day bar and the now line, in the viewer time zone in ${colorScheme} mode`, async ({ page }) => {
  await openCalendar(page, 'week/2026-10-09', {}, colorScheme);
  await expect(page.getByRole('heading', { name: '5 – 11 October 2026' })).toBeVisible();

  // The series is expanded by the service: one Standup a day, Monday to Friday.
  await expect(page.getByRole('button', { name: /^Standup, / })).toHaveCount(5);
  await expect(page.getByRole('button', { name: 'Q4 pricing review, Mon 5 Oct 13:00 – 14:30, Room 4B' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Offsite prep, Wed 7 Oct All day/ })).toBeVisible();
  await expect(page.getByTestId('now-line')).toHaveCount(1);

  // The hidden calendar's events are not drawn.
  await expect(page.getByRole('checkbox', { name: 'Team rota' })).not.toBeChecked();
  await expect(page.getByText('hidden', { exact: true })).toBeVisible();

  // 00:00 on Monday 5 October to 00:00 on Monday 12 October, in UTC+7.
  await latestRange(page).toEqual({ start_after: '2026-10-04T17:00:00.000Z', end_before: '2026-10-11T17:00:00.000Z' });
});

test('speaks the language of the profile, with its own date order', async ({ page }) => {
  await openCalendar(page, 'week/2026-10-09', { locale: 'vi' });
  await expect(page.getByRole('heading', { level: 1, name: '5 – 11 tháng 10, 2026' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Tuần' })).toBeChecked();
  await expect(page.getByRole('button', { name: 'Sự kiện mới' })).toBeVisible();
  await page.getByRole('radio', { name: 'Tháng' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Tháng 10 năm 2026' })).toBeVisible();

  await page.getByRole('radio', { name: 'Tuần' }).click();
  await openEvent(page, /^Standup, /);
  const dialog = page.getByRole('dialog', { name: 'Sửa sự kiện' });
  // The date is written in Vietnamese, with the month after the day; the time is its own field.
  await expect(dialog.getByRole('combobox', { name: 'Bắt đầu', exact: true })).toHaveValue('5 tháng 10, 2026');
  await expect(dialog.getByRole('combobox', { name: 'Giờ Bắt đầu' })).toHaveValue('09:00');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('switches to the month, the day and the agenda, and keeps the view in the address', async ({ page }) => {
  await openCalendar(page);
  await page.getByRole('radio', { name: 'Month' }).click();
  await expect(page).toHaveURL(/#\/calendar\/month\/2026-10-09$/);
  await expect(page.getByRole('heading', { level: 1, name: 'October 2026' })).toBeVisible();
  const month = page.getByTestId('month-grid');
  await expect(month.getByRole('group')).toHaveCount(35);
  await expect(month.getByRole('button', { name: /^Run club, Sat 10 Oct/ })).toBeVisible();
  // Thursday 8 October has four events: three chips and "+1 more".
  await expect(month.getByRole('button', { name: 'Show 1 more event on Thursday 8 October' })).toBeVisible();
  await expect(month.getByText('+1 more')).toBeVisible();

  // The grid shows the weeks 28 September to 1 November, in UTC+7.
  await latestRange(page).toEqual({ start_after: '2026-09-27T17:00:00.000Z', end_before: '2026-11-01T17:00:00.000Z' });

  await page.getByRole('radio', { name: 'Agenda' }).click();
  await expect(page).toHaveURL(/#\/calendar\/agenda\/2026-10-09$/);
  await expect(page.getByRole('heading', { name: 'Today · Fri 9 Oct' })).toBeVisible();
  // An event that crosses midnight is listed on the day it starts, with both days in its time.
  await expect(page.getByRole('heading', { name: 'Monday 19 October' })).toBeVisible();
  await expect(page.getByText('Mon 22:00 → Tue 02:00')).toBeVisible();

  await page.getByRole('radio', { name: 'Day' }).click();
  await expect(page).toHaveURL(/#\/calendar\/day\/2026-10-09$/);
  await expect(page.getByRole('button', { name: /^Weekly review, Fri 9 Oct/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Run club, / })).toHaveCount(0);
});

test('moves through time with the buttons and the keyboard', async ({ page }) => {
  await openCalendar(page);
  await page.getByRole('button', { name: 'Next week' }).click();
  await expect(page).toHaveURL(/#\/calendar\/week\/2026-10-16$/);
  await expect(page.getByRole('heading', { name: '12 – 18 October 2026' })).toBeVisible();

  await page.keyboard.press('PageUp');
  await expect(page).toHaveURL(/week\/2026-10-09$/);
  // Arrows move the day when the view, not a button, has the focus.
  await page.getByTestId('time-grid').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page).toHaveURL(/week\/2026-10-10$/);
  await page.keyboard.press('PageDown');
  await page.keyboard.press('t');
  await expect(page).toHaveURL(/week\/2026-10-09$/);

  await page.keyboard.press('m');
  await expect(page).toHaveURL(/month\/2026-10-09$/);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('ArrowDown');
  await expect(page).toHaveURL(/month\/2026-10-16$/);
  await page.keyboard.press('w');
  await expect(page).toHaveURL(/week\/2026-10-16$/);
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await expect(page).toHaveURL(/week\/2026-10-09$/);
});

test('picks a day in the mini calendar, including one from the neighbouring month', async ({ page }) => {
  await openCalendar(page);
  await expect(page.getByRole('button', { name: 'Monday, September 28, 2026' })).toBeVisible();
  await settled(page);
  // Astryx's calendar marks the neighbouring month's days disabled; the panel still lets you pick them.
  await page.getByRole('button', { name: 'Monday, September 28, 2026' }).click({ force: true });
  await expect(page).toHaveURL(/week\/2026-09-28$/);
  await expect(page.getByRole('heading', { name: '28 September – 4 October 2026' })).toBeVisible();
});

for (const colorScheme of ['light', 'dark'] as const) test(`creates an event from New event and sends the times in the event zone in ${colorScheme} mode`, async ({ page }) => {
  await openCalendar(page, 'week/2026-10-09', {}, colorScheme);
  await page.getByRole('button', { name: 'New event' }).click();
  const dialog = page.getByRole('dialog', { name: 'New event' });
  await expect(dialog).toBeVisible();

  // Nothing is sent without a title.
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(said(dialog, 'Give the event a title.')).toBeVisible();
  expect(await writes(page)).toHaveLength(0);

  await dialog.getByRole('textbox', { name: 'Title' }).fill('Planning session');
  await dialog.getByRole('textbox', { name: 'Location' }).fill('Room 3C');
  await dialog.getByRole('textbox', { name: 'Add an attendee by email' }).fill('dana@northwind.example');
  await dialog.getByRole('textbox', { name: 'Add an attendee by email' }).press('Enter');
  await expect(dialog.getByRole('button', { name: 'Remove dana@northwind.example' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);

  await write(page).toMatchObject({ method: 'POST', path: '/calendar/events' });
  // "New event" starts at the next full hour today (it is 10:42) and lasts an hour.
  expect((await writes(page))[0].body).toEqual({
    title: 'Planning session', description: '', location: 'Room 3C',
    start_time: '2026-10-09T11:00:00+07:00', end_time: '2026-10-09T12:00:00+07:00',
    start_timezone: await viewerZone(page), end_timezone: await viewerZone(page), is_all_day: false,
    calendar_id: 'cal-personal', attendees: [{ email: 'dana@northwind.example' }],
  });
});

test('opens New event with the shortcut, and Escape closes it', async ({ page }) => {
  await openCalendar(page);
  await expect(page.getByTestId('time-grid')).toBeVisible();
  await page.keyboard.press('c');
  const dialog = page.getByRole('dialog', { name: 'New event' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await page.keyboard.press('ControlOrMeta+n');
  await expect(dialog).toBeVisible();
});

test('creates an event by clicking an empty part of the grid', async ({ page }) => {
  await openCalendar(page);
  const column = page.getByRole('group', { name: 'Thursday 8 October' });
  const box = (await column.boundingBox())!;
  // 14:15 on Thursday sits 14.25 of the day's 24 hours down; the click snaps to the half hour before.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * (14.25 / 24));
  const dialog = page.getByRole('dialog', { name: 'New event' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Sync');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await write(page).toMatchObject({ method: 'POST', path: '/calendar/events', body: { start_time: '2026-10-08T14:00:00+07:00', end_time: '2026-10-08T15:00:00+07:00' } });
});

test('edits a single event: its title, its time and its attendees', async ({ page }) => {
  await openCalendar(page);
  await openEvent(page, /^1:1 with Minh, Tue 6 Oct/);
  const dialog = page.getByRole('dialog', { name: 'Edit event' });
  await expect(dialog.getByRole('textbox', { name: 'Title' })).toHaveValue('1:1 with Minh');
  // The calendar of an existing event cannot change.
  const calendar = dialog.getByRole('combobox', { name: 'Calendar' });
  await expect(calendar).toBeDisabled();
  await expect(calendar).toHaveText('Work');

  await dialog.getByRole('textbox', { name: 'Title' }).fill('1:1 with Minh (moved)');
  const time = dialog.getByRole('combobox', { name: 'Starts time' });
  await expect(time).toHaveValue('15:00');
  await time.fill('16:00');
  await time.press('Enter');
  await dialog.getByRole('textbox', { name: 'Add an attendee by email' }).fill('dana@northwind.example');
  await dialog.getByRole('textbox', { name: 'Add an attendee by email' }).press('Enter');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);

  // Moving the start keeps the hour-long duration.
  await write(page, 0).toMatchObject({
    method: 'PATCH', path: '/calendar/events/ev-minh',
    body: { title: '1:1 with Minh (moved)', start_time: '2026-10-06T16:00:00+07:00', end_time: '2026-10-06T17:00:00+07:00' },
  });
  await write(page, 1).toMatchObject({ method: 'POST', path: '/calendar/events/ev-minh/attendees', body: [{ email: 'dana@northwind.example' }] });
});

test('deletes a single event after confirming', async ({ page }) => {
  await openCalendar(page);
  await openEvent(page, /^Dentist, Thu 8 Oct/);
  const dialog = page.getByRole('dialog', { name: 'Edit event' });
  await dialog.getByRole('button', { name: 'Delete…' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete “Dentist”?' });
  await expect(confirm).toContainText('This can’t be undone.');
  await confirm.getByRole('button', { name: 'Delete event' }).click();
  await expect(confirm).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Dentist, / })).toHaveCount(0);
  await write(page).toMatchObject({ method: 'DELETE', path: '/calendar/events/ev-dentist' });
});

for (const colorScheme of ['light', 'dark'] as const) test(`edits one occurrence of a series, or this and the following ones in ${colorScheme} mode`, async ({ page }) => {
  await openCalendar(page, 'week/2026-10-09', {}, colorScheme);
  await openEvent(page, /^Standup, Fri 9 Oct/);
  const dialog = page.getByRole('dialog', { name: 'Edit event' });
  await expect(dialog).toContainText('One occurrence of a repeating event (Friday 9 October, 09:00).');
  await expect(dialog.getByRole('combobox', { name: 'Repeat', exact: true })).toHaveText('Every weekday');
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Standup (hybrid)');
  await dialog.getByRole('button', { name: 'Save' }).click();

  // A second step asks how much of the series changes.
  const scope = page.getByRole('dialog', { name: 'Step 2 of 2 · Apply the change to' });
  await expect(scope.getByRole('radio', { name: 'This event' })).toBeChecked();
  await choose(scope, 'This and following events');
  await scope.getByRole('button', { name: 'Save' }).click();
  await expect(scope).toHaveCount(0);

  await write(page, 0).toMatchObject({ method: 'POST', path: '/calendar/events/ev-standup/split-series', body: { split_at: '2026-10-09T09:00:00+07:00', title: 'Standup (hybrid)' } });

  await openEvent(page, /^Standup, Thu 8 Oct/);
  await page.getByRole('dialog', { name: 'Edit event' }).getByRole('textbox', { name: 'Title' }).fill('Standup (one day)');
  await page.getByRole('dialog', { name: 'Edit event' }).getByRole('button', { name: 'Save' }).click();
  await page.getByRole('dialog', { name: 'Step 2 of 2 · Apply the change to' }).getByRole('button', { name: 'Save' }).click();
  await write(page, 1).toMatchObject({ method: 'POST', path: '/calendar/events/ev-standup/modify-instance', body: { original_start: '2026-10-08T09:00:00+07:00', title: 'Standup (one day)' } });
});

test('a new repeat pattern cannot apply to one occurrence only', async ({ page }) => {
  await openCalendar(page);
  await openEvent(page, /^Standup, Fri 9 Oct/);
  const dialog = page.getByRole('dialog', { name: 'Edit event' });
  await dialog.getByRole('combobox', { name: 'Repeat', exact: true }).click();
  await page.getByRole('option', { name: 'Daily' }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  const scope = page.getByRole('dialog', { name: 'Step 2 of 2 · Apply the change to' });
  await expect(scope.getByRole('radio', { name: 'This event' })).toBeDisabled();
  await expect(scope).toContainText('Not available: a new repeat pattern applies to a whole run of events.');
  await expect(scope.getByRole('radio', { name: 'This and following events' })).toBeChecked();
});

test('deletes one occurrence, the following ones, or the whole series', async ({ page }) => {
  await openCalendar(page);
  await openEvent(page, /^Standup, Fri 9 Oct/);
  await page.getByRole('dialog', { name: 'Edit event' }).getByRole('button', { name: 'Delete…' }).click();
  // A series asks which events inside the editor, so this is a dialog; a single event asks in an alert dialog.
  const confirm = page.getByRole('dialog', { name: 'Delete “Standup”?' });
  await expect(confirm).toContainText('It repeats. Choose which events to delete.');
  await expect(confirm.getByRole('radio', { name: 'This event · Fri 9 Oct' })).toBeChecked();
  await confirm.getByRole('button', { name: 'Delete event' }).click();
  await expect(confirm).toHaveCount(0);
  await write(page, 0).toMatchObject({ method: 'POST', path: '/calendar/events/ev-standup/cancel-instance', body: { original_start: '2026-10-09T09:00:00+07:00' } });
  // The occurrence is gone from the grid; the other days keep theirs.
  await expect(page.getByRole('button', { name: /^Standup, / })).toHaveCount(4);

  await openEvent(page, /^Standup, Thu 8 Oct/);
  await page.getByRole('dialog', { name: 'Edit event' }).getByRole('button', { name: 'Delete…' }).click();
  await choose(page, 'All events');
  await page.getByRole('button', { name: 'Delete event' }).click();
  await write(page, 1).toMatchObject({ method: 'DELETE', path: '/calendar/events/ev-standup' });
  await expect(page.getByRole('button', { name: /^Standup, / })).toHaveCount(0);
});

test('hides and shows a calendar from the side panel', async ({ page }) => {
  await openCalendar(page);
  const side = page.getByRole('complementary', { name: 'Calendar' });
  await choose(side, 'Work');
  await expect(page.getByRole('button', { name: /^Standup, / })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Run club, / })).toBeVisible();
  await write(page, 0).toMatchObject({ method: 'PATCH', path: '/calendar/calendars/cal-work', body: { is_visible: false } });

  await choose(side, 'Work');
  await expect(page.getByRole('button', { name: /^Standup, / })).toHaveCount(5);
  await write(page, 1).toMatchObject({ method: 'PATCH', path: '/calendar/calendars/cal-work', body: { is_visible: true } });
});

test('manages a calendar: new, rename, colour, time zone and delete', async ({ page }) => {
  await openCalendar(page);

  await page.getByRole('button', { name: 'New calendar' }).click();
  let dialog = page.getByRole('dialog', { name: 'New calendar' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Travel');
  await choose(dialog, 'Purple');
  await dialog.getByRole('button', { name: 'Create calendar' }).click();
  await expect(page.getByRole('checkbox', { name: 'Travel' })).toBeVisible();
  await write(page, 0).toMatchObject({ method: 'POST', path: '/calendar/calendars', body: { name: 'Travel', color: 'blue-1', account_id: 'acc-local' } });

  await page.getByRole('button', { name: 'Actions for Travel' }).click();
  await page.getByRole('menuitem', { name: 'Rename…' }).click();
  dialog = page.getByRole('dialog', { name: 'Rename calendar' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Trips');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('checkbox', { name: 'Trips' })).toBeVisible();
  await write(page, 1).toMatchObject({ method: 'PATCH', path: expect.stringMatching(/^\/calendar\/calendars\/cal-new-/), body: { name: 'Trips' } });

  await page.getByRole('button', { name: 'Actions for Trips' }).click();
  await page.getByRole('menuitem', { name: 'Colour' }).click();
  await choose(page.getByRole('dialog', { name: 'Calendar colour' }), 'Graphite');
  await page.getByRole('dialog', { name: 'Calendar colour' }).getByRole('button', { name: 'Save' }).click();
  await write(page, 2).toMatchObject({ method: 'PATCH', path: expect.stringMatching(/^\/calendar\/calendars\/cal-new-/), body: { color: 'graphite' } });

  // Team rota keeps Berlin time: one click moves it to the viewer's zone.
  await page.getByRole('button', { name: 'Actions for Team rota' }).click();
  await page.getByRole('menuitem', { name: /^Use my time zone/ }).click();
  await write(page, 3).toMatchObject({ method: 'PATCH', path: '/calendar/calendars/cal-rota', body: { timezone: await viewerZone(page) } });

  await page.getByRole('button', { name: 'Actions for Trips' }).click();
  await page.getByRole('menuitem', { name: 'Delete calendar…' }).click();
  await page.getByRole('alertdialog', { name: 'Delete “Trips”?' }).getByRole('button', { name: 'Delete calendar' }).click();
  await expect(page.getByRole('checkbox', { name: 'Trips' })).toHaveCount(0);
  await write(page, 4).toMatchObject({ method: 'DELETE', path: expect.stringMatching(/^\/calendar\/calendars\/cal-new-/) });
});

test('changes the display time zone on this device and lists the accounts', async ({ page }) => {
  await openCalendar(page);
  await page.getByRole('button', { name: 'Change' }).click();
  const dialog = page.getByRole('dialog', { name: 'Time zone' });
  // A searchable select opens from a button whose name carries the current zone.
  await dialog.getByRole('button', { name: /Show times in/ }).click();
  await page.getByRole('option', { name: 'Europe/Berlin' }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('zone-value')).toContainText('Europe/Berlin · GMT+2');
  // The grid is drawn in Berlin: the request window moved with it.
  await latestRange(page).toMatchObject({ start_after: '2026-10-04T22:00:00.000Z' });
  // Choosing a zone is local to the device: nothing was written to the service.
  expect(await writes(page)).toHaveLength(0);

  await page.getByRole('button', { name: 'Manage accounts' }).click();
  const accounts = page.getByRole('dialog', { name: 'Calendar accounts' });
  await expect(accounts).toContainText('amy@northwind.example');
  await expect(accounts).toContainText('Connecting Google or Microsoft calendars isn’t available yet.');
});

for (const colorScheme of ['light', 'dark'] as const) test(`keeps event text readable on its colour in ${colorScheme} mode (4.5:1 at least)`, async ({ page }) => {
  await openCalendar(page, 'week/2026-10-09', {}, colorScheme);
  // The events arrive after the grid: measure once they are all drawn.
  await expect(page.getByRole('button', { name: /^Standup, / })).toHaveCount(5);
  await expect(page.getByRole('button', { name: /^Run club, / })).toBeVisible();
  const week = await eventContrast(page);
  await page.keyboard.press('m');
  await expect(page.getByTestId('month-grid').getByRole('button', { name: /^Standup, / })).toHaveCount(20);
  await expect(page.getByTestId('month-grid').getByRole('button', { name: /^Team offsite, / })).toBeVisible();
  const month = await eventContrast(page);
  // Every colour in use is on screen: blue, sky, purple and graphite events, with their times and places.
  expect(week.length).toBeGreaterThan(20);
  expect(month.length).toBeGreaterThan(40);
  for (const { text, ratio } of [...week, ...month]) expect(ratio, `"${text}"`).toBeGreaterThanOrEqual(4.5);
});

test('creates an all-day event from dates alone, midnight to midnight in the event zone', async ({ page }) => {
  await openCalendar(page);
  await page.getByRole('button', { name: 'New event' }).click();
  const dialog = page.getByRole('dialog', { name: 'New event' });
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Company day');
  await expect(dialog.getByRole('combobox', { name: 'Starts time' })).toBeVisible();
  await choose(dialog, 'All day');
  await expect(dialog.getByRole('checkbox', { name: 'All day' })).toBeChecked();
  await expect(dialog.getByRole('combobox', { name: 'Starts time' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await write(page).toMatchObject({
    method: 'POST', path: '/calendar/events',
    body: { title: 'Company day', is_all_day: true, start_time: '2026-10-09T00:00:00+07:00', end_time: '2026-10-10T00:00:00+07:00' },
  });
});

test('refuses an end before the start and says so on the field', async ({ page }) => {
  await openCalendar(page);
  await page.getByRole('button', { name: 'New event' }).click();
  const dialog = page.getByRole('dialog', { name: 'New event' });
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Backwards');
  // The event starts at 11:00 (the next full hour); ending at 10:00 is the day before it ends.
  const ends = dialog.getByRole('combobox', { name: 'Ends time' });
  await ends.fill('10:00');
  await ends.press('Enter');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(said(dialog, 'The end must be after the start.')).toBeVisible();
  expect(await writes(page)).toHaveLength(0);
  await expect(dialog).toBeVisible();
});

test('adds an attendee only once it is an address, and removes the last one with Backspace', async ({ page }) => {
  await openCalendar(page);
  await page.getByRole('button', { name: 'New event' }).click();
  const dialog = page.getByRole('dialog', { name: 'New event' });
  const people = dialog.getByRole('textbox', { name: 'Add an attendee by email' });
  await people.fill('not-an-address');
  await people.press('Enter');
  await expect(said(dialog, 'Enter a valid email address.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: /^Remove / })).toHaveCount(0);

  // Correcting the text clears the message; two addresses become two tokens, and a repeat is ignored.
  await people.fill('dana@northwind.example');
  await expect(dialog.getByText('Enter a valid email address.')).toHaveCount(0);
  await people.press('Enter');
  await people.fill('minh@northwind.example');
  await people.press(',');
  await people.fill('DANA@northwind.example');
  await people.press('Enter');
  await expect(dialog.getByRole('button', { name: /^Remove / })).toHaveCount(2);

  await people.press('Backspace');
  await expect(dialog.getByRole('button', { name: /^Remove / })).toHaveCount(1);
  await expect(dialog.getByRole('button', { name: 'Remove dana@northwind.example' })).toBeVisible();
});

test('keeps the editor open, with what was typed, when the service refuses the save', async ({ page }) => {
  await openCalendar(page, 'week/2026-10-09', { failWrites: true });
  await page.getByRole('button', { name: 'New event' }).click();
  const dialog = page.getByRole('dialog', { name: 'New event' });
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Planning session');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(said(dialog, 'Couldn’t reach the calendar service. Try again.')).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Title' })).toHaveValue('Planning session');
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeEnabled();

  // The same dialog saves once the service answers again.
  await page.evaluate(() => { (window as unknown as { __calendar: { failWrites: boolean } }).__calendar.failWrites = false; });
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => (await writes(page)).length).toBe(2);
});

test('Escape closes the editor and the focus goes back to what opened it', async ({ page }) => {
  await openCalendar(page);
  const opener = page.getByRole('button', { name: 'New event' });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'New event' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();

  // An event opens from the keyboard too, and gives the focus back to its own button.
  const event = page.getByRole('button', { name: /^Weekly review, Fri 9 Oct/ });
  await event.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Edit event' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(event).toBeFocused();
});

test('works the month: select a day, open it, and create at nine with a double click', async ({ page }) => {
  await openCalendar(page, 'month/2026-10-09');
  const month = page.getByTestId('month-grid');
  const tuesday = month.getByRole('group', { name: 'Tuesday 13 October' });
  // An event still on its way in may be under the click.
  await expect(tuesday).toBeVisible();
  await settled(page);
  await tuesday.click({ position: { x: 8, y: 80 } });
  await expect(tuesday).toHaveAttribute('data-selected', 'true');
  // Choosing a day only selects it: the view and the address stay.
  await expect(page).toHaveURL(/month\/2026-10-13$/);

  await month.getByRole('group', { name: 'Tuesday 20 October' }).dblclick({ position: { x: 8, y: 100 } });
  const dialog = page.getByRole('dialog', { name: 'New event' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Review');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await write(page).toMatchObject({ method: 'POST', path: '/calendar/events', body: { start_time: '2026-10-20T09:00:00+07:00', end_time: '2026-10-20T10:00:00+07:00' } });

  await month.getByRole('button', { name: 'Show 1 more event on Thursday 8 October' }).click();
  await expect(page).toHaveURL(/day\/2026-10-08$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Thursday 8 October' })).toBeVisible();
});

test('shows the agenda loading, then its events, with the screen kept in place', async ({ page }) => {
  await openCalendar(page, 'agenda/2026-10-09', { holdEvents: true });
  await expect(page.getByRole('status', { name: 'Loading calendar…' })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Updating calendar…' })).toBeVisible();
  await page.evaluate(() => { (window as unknown as { __calendar: { holdEvents: boolean } }).__calendar.holdEvents = false; });
  await expect(page.getByRole('heading', { name: 'Today · Fri 9 Oct' })).toBeVisible();
  await expect(page.getByRole('status', { name: 'Loading calendar…' })).toHaveCount(0);
  await expect(page.getByRole('progressbar', { name: 'Updating calendar…' })).toHaveCount(0);
});

test('says when nothing is scheduled in the agenda, and offers a new event', async ({ page }) => {
  await openCalendar(page, 'agenda/2027-03-03');
  await expect(page.getByRole('heading', { name: 'Nothing scheduled' })).toBeVisible();
  await page.getByTestId('agenda').getByRole('button', { name: 'New event' }).click();
  await expect(page.getByRole('dialog', { name: 'New event' })).toBeVisible();
});

test('folds the header and drops the side panel in a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 900 });
  await openCalendar(page);
  await expect(page.getByTestId('time-grid')).toBeVisible();
  // No side panel, and no segmented view switch: a menu names the view, and a plus adds an event.
  await expect(page.getByRole('complementary', { name: 'Calendar' })).toHaveCount(0);
  await expect(page.getByRole('radio', { name: 'Month' })).toHaveCount(0);
  const views = page.getByRole('button', { name: 'View: Week' });
  await views.click();
  await page.getByRole('menuitem', { name: 'Agenda' }).click();
  await expect(page).toHaveURL(/#\/calendar\/agenda\/2026-10-09$/);
  await expect(page.getByTestId('agenda')).toBeVisible();
  // The agenda has room for neither arrow in this header; Today and the keys still move it.
  await expect(page.getByRole('button', { name: 'Next 30 days' })).toHaveCount(0);

  await page.getByRole('button', { name: 'New event' }).click();
  await expect(page.getByRole('dialog', { name: 'New event' })).toBeVisible();
});

test('picks a recurrence from the editor: weekly, three times, as a rule the service understands', async ({ page }) => {
  await openCalendar(page);
  await page.getByRole('button', { name: 'New event' }).click();
  const dialog = page.getByRole('dialog', { name: 'New event' });
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Yoga');
  await dialog.getByRole('combobox', { name: 'Repeat', exact: true }).click();
  await page.getByRole('option', { name: 'Weekly on Friday' }).click();
  await choose(dialog, 'After 10 times');
  await dialog.getByRole('spinbutton', { name: 'times' }).fill('3');
  await dialog.getByRole('spinbutton', { name: 'times' }).press('Enter');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await write(page).toMatchObject({ method: 'POST', path: '/calendar/events', body: { title: 'Yoga', recurrence_rule: 'FREQ=WEEKLY;BYDAY=FR;COUNT=3' } });
});

test('disconnects an account only after confirming, and says when it cannot', async ({ page }) => {
  await openCalendar(page, 'week/2026-10-09', { failWrites: true });
  await page.getByRole('button', { name: 'Manage accounts' }).click();
  const accounts = page.getByRole('dialog', { name: 'Calendar accounts' });
  await accounts.getByRole('button', { name: 'Disconnect amy@northwind.example' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Disconnect amy@northwind.example?' });
  await expect(confirm).toContainText('Its calendars and their events are removed from kAI.');

  // Cancel leaves everything as it was and sends nothing.
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toHaveCount(0);
  expect(await writes(page)).toHaveLength(0);

  // A refusal is said in the dialog, which stays; the next try goes through.
  await accounts.getByRole('button', { name: 'Disconnect amy@northwind.example' }).click();
  await confirm.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(said(confirm, 'Couldn’t disconnect the account. Try again.')).toBeVisible();
  await page.evaluate(() => { (window as unknown as { __calendar: { failWrites: boolean } }).__calendar.failWrites = false; });
  await confirm.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect.poll(async () => (await writes(page)).at(-1)).toMatchObject({ method: 'DELETE', path: '/calendar/accounts/acc-local' });
});

test('creates an all-day event by clicking the all-day row under a day', async ({ page }) => {
  await openCalendar(page);
  const label = (await page.getByTestId('time-grid').getByText('All day', { exact: true }).boundingBox())!;
  const saturday = (await page.getByRole('group', { name: 'Saturday 10 October' }).boundingBox())!;
  await page.mouse.click(saturday.x + saturday.width / 2, label.y + label.height / 2);
  const dialog = page.getByRole('dialog', { name: 'New event' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: 'All day' })).toBeChecked();
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Park day');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await write(page).toMatchObject({
    method: 'POST', path: '/calendar/events',
    body: { title: 'Park day', is_all_day: true, start_time: '2026-10-10T00:00:00+07:00', end_time: '2026-10-11T00:00:00+07:00' },
  });
});

test('switches the view with D, W, M and A, and leaves the letters alone while typing or in a dialog', async ({ page }) => {
  await openCalendar(page);
  await expect(page.getByTestId('time-grid')).toBeVisible();
  for (const [key, view] of [['d', 'day'], ['m', 'month'], ['a', 'agenda'], ['w', 'week']] as const) {
    await page.keyboard.press(key);
    await expect(page).toHaveURL(new RegExp(`#/calendar/${view}/2026-10-09$`));
  }

  // The same letters typed into a field are text, not shortcuts.
  await page.keyboard.press('c');
  const dialog = page.getByRole('dialog', { name: 'New event' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Title' }).fill('');
  await page.keyboard.type('Dad and mum at the cinema');
  await expect(dialog.getByRole('textbox', { name: 'Title' })).toHaveValue('Dad and mum at the cinema');
  await expect(page).toHaveURL(/#\/calendar\/week\/2026-10-09$/);
  await expect(page.getByRole('dialog')).toHaveCount(1);

  // And a focused dialog button is not a view: the keys do nothing behind it either.
  await dialog.getByRole('button', { name: 'Cancel' }).focus();
  await page.keyboard.press('m');
  await expect(page).toHaveURL(/#\/calendar\/week\/2026-10-09$/);
});

test('fits the whole month, Sunday included, inside the side panel', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openCalendar(page);
  const panel = page.getByRole('complementary', { name: 'Calendar' });
  const month = panel.getByRole('grid').first();
  await expect(month).toBeVisible();
  const [grid, side] = [(await month.boundingBox())!, (await panel.boundingBox())!];
  expect(grid.x + grid.width).toBeLessThanOrEqual(side.x + side.width);
  // Every day of the week is inside the panel too, not just the grid's box.
  const sunday = (await month.getByRole('columnheader').last().boundingBox())!;
  expect(sunday.x + sunday.width).toBeLessThanOrEqual(side.x + side.width);
});
