import { expect, test, type Locator, type Page } from '@playwright/test';
import { received, settingsFixture, type SettingsFixtureOptions } from './settings-fixture';

// A device in Berlin, so "detected" and "stored" (Asia/Ho_Chi_Minh) differ and the device's zone is easy to recognise.
// The window is the size the boards are drawn for.
test.use({ timezoneId: 'Europe/Berlin', locale: 'en-US', viewport: { width: 1440, height: 900 } });

async function open(page: Page, hash: string, options: SettingsFixtureOptions = {}) {
  await settingsFixture(page, { consent: 'granted', ...options });
  await page.goto(`/#${hash}`);
  await page.getByRole('button', { name: 'Sign in with your browser' }).click();
}

/** The body of the most recent request, once Identity has received one. */
async function sentBody(page: Page, method: string, path: string) {
  await expect.poll(async () => (await received(page, method, path)).length, { message: `${method} ${path}` }).toBeGreaterThan(0);
  return (await received(page, method, path)).at(-1)!.body;
}

type Hooks = { __identity: { fail: boolean; failWrites: boolean; hold: boolean }; __releaseWrites: () => void };
/** Change what the faked Identity does from here on: let reads work again, refuse or hold writes. */
const identity = (page: Page, changes: Partial<Hooks['__identity']>) => page.evaluate((next) => { Object.assign((window as unknown as Hooks).__identity, next); }, changes);
/** Answer the writes that were held while `hold` was on. */
const releaseWrites = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__releaseWrites());

/** Astryx switches and radios are real inputs inside their row: a click on the control is what a mouse does. */
const flip = (control: Locator) => control.click();
const pick = flip;
const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });
/** The sidebar: the primary navigation, whichever language the app is in. */
const sidebar = (page: Page) => page.getByRole('navigation', { name: /^(Primary|Điều hướng chính)$/ });
/** A toast: Astryx's viewport wraps each one in an element marked `data-toast-id`; the text is also copied into a hidden live region. */
const toast = (page: Page, text: string | RegExp) => page.locator('[data-toast-id]').filter({ hasText: text });
const section = (page: Page, name: string) => page.getByRole('link', { name: new RegExp(`^${name}`) });
/** The Save button of the bar at the foot of the page, which is there while there are unsaved changes. */
const saveButton = (page: Page) => page.getByRole('button', { name: 'Save', exact: true });
const discardButton = (page: Page) => page.getByRole('button', { name: 'Discard', exact: true });
const settingsRequests = (page: Page) => received(page, 'PATCH', '/users/me/settings');
/** The time-zone picker: a button that opens a searchable list. */
const zoneButton = (page: Page) => page.getByRole('button', { name: /^Your time zone/ });
const countryButton = (scope: Page | Locator) => scope.getByRole('button', { name: /^Country/ });
/** The search field inside whichever Selector list is open. */
const listSearch = (page: Page) => page.getByRole('combobox', { name: 'Search options' });
const NAME = 'Display name';

test('loads the profile, time and location, and privacy from Identity', async ({ page }) => {
  await open(page, '/settings');
  await expect(page).toHaveURL(/#\/settings\/profile$/);
  await expect(heading(page, 'Profile')).toBeVisible();
  await expect(page.getByRole('textbox', { name: NAME })).toHaveValue('Linh Pham');
  await expect(page.getByRole('textbox', { name: 'Username' })).toHaveValue('linh');
  await expect(page.getByRole('textbox', { name: 'Username' })).toHaveAttribute('readonly', '');
  await expect(page.getByRole('textbox', { name: 'Email' })).toHaveValue('linh@northwind.example');
  const roles = page.getByRole('region', { name: 'Roles and groups' });
  await expect(roles.getByText('Member · Northwind')).toBeVisible();
  await expect(roles.getByText('Member · Procurement')).toBeVisible();
  // Nothing has changed, so there is nothing to save: the bar is not there.
  await expect(saveButton(page)).toHaveCount(0);

  await section(page, 'Time & location').click();
  await expect(heading(page, 'Time & location')).toBeVisible();
  // The picker shows the zone the way its list does: the underscores of the zone's name are spaces.
  await expect(zoneButton(page)).toContainText('Asia/Ho Chi Minh');
  await expect(page.getByText(/^GMT\+7 · \d\d:\d\d now$/)).toBeVisible();
  await expect(countryButton(page)).toContainText('Vietnam');
  await expect(page.getByRole('textbox', { name: 'City' })).toHaveValue('Ho Chi Minh City');
  await expect(page.getByRole('combobox', { name: 'Language' })).toContainText('Match my device (English)');
  await expect(page.getByRole('combobox', { name: 'Week starts on' })).toContainText('Monday');
  await expect(page.getByRole('radio', { name: '24-hour · 14:30' })).toBeChecked();
  await expect(page.getByRole('radio', { name: '12-hour · 2:30 pm' })).not.toBeChecked();

  await section(page, 'Privacy').click();
  await expect(heading(page, 'Privacy')).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Share my time zone' })).toBeChecked();
  await expect(page.getByRole('switch', { name: 'Share an approximate location' })).toBeChecked();
  await expect(page.getByText('Choice recorded 01/09/2026 · terms v1 · up to date')).toBeVisible();
  await expect(page.getByText('Ho Chi Minh City, Vietnam')).toBeVisible();

  expect((await received(page, 'GET', '/me')).length).toBeGreaterThan(0);
  expect((await received(page, 'GET', '/users/me/preferences')).length).toBeGreaterThan(0);
});

test('has exactly one level-1 heading on every screen', async ({ page }) => {
  await open(page, '/settings/profile');
  for (const [link, title] of [
    ['Profile', 'Profile'], ['Time & location', 'Time & location'], ['Privacy', 'Privacy'], ['Appearance', 'Appearance'], ['Keyboard', 'Keyboard'],
  ]) {
    await section(page, link).click();
    await expect(heading(page, title)).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  }
});

test('lists the five sections, marks the open one, and moves between them with the arrow keys', async ({ page }) => {
  await open(page, '/settings/profile');
  const list = page.getByRole('navigation', { name: 'Settings sections' });
  await expect(list.getByRole('link')).toHaveText([/^Profile/, /^Time & location/, /^Privacy/, /^Appearance/, /^Keyboard/]);
  // The open section is marked as the current one, and only that one.
  await expect(section(page, 'Profile')).toHaveAttribute('aria-current', 'true');
  await expect(section(page, 'Privacy')).not.toHaveAttribute('aria-current', /.+/);
  await section(page, 'Profile').focus();
  await page.keyboard.press('ArrowDown');
  await expect(section(page, 'Time & location')).toBeFocused();
  await page.keyboard.press('End');
  await expect(section(page, 'Keyboard')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(heading(page, 'Keyboard')).toBeVisible();
  await expect(section(page, 'Keyboard')).toHaveAttribute('aria-current', 'true');
  await expect(section(page, 'Profile')).not.toHaveAttribute('aria-current', /.+/);
  await expect(page).toHaveURL(/#\/settings\/keyboard$/);
});

test('shows the organization role and each group the way the profile board does', async ({ page }) => {
  await open(page, '/settings/profile', { admin: true });
  await expect(heading(page, 'Profile')).toBeVisible();
  const roles = page.getByRole('region', { name: 'Roles and groups' });
  // The org admin row is first, then one row per group, each with the kind of scope it is.
  await expect(roles.getByText('Organization admin', { exact: true })).toBeVisible();
  await expect(roles.getByText('Group admin · Finance', { exact: true })).toBeVisible();
  await expect(roles.getByText('Member · Operations', { exact: true })).toBeVisible();
  await expect(roles.getByText('Organization', { exact: true })).toBeVisible();
  await expect(roles.getByText('Group', { exact: true })).toHaveCount(2);
  await expect(roles.getByRole('listitem')).toHaveText([/^Organization admin/, /^Group admin · Finance/, /^Member · Operations/]);
  // The same three appear as badges under the name, above the list.
  const content = page.getByRole('main');
  await expect(content.getByText('Linh Pham', { exact: true })).toBeVisible();
  for (const label of ['Organization admin', 'Group admin · Finance', 'Member · Operations']) {
    await expect(content.getByText(label, { exact: true }), label).toHaveCount(2);
  }
  // Sign-in details are read-only, and say who manages them.
  await expect(page.getByText('Managed elsewhere.')).toBeVisible();
});

test('saves the display name and shows it in the sidebar', async ({ page }) => {
  await open(page, '/settings/profile');
  const name = page.getByRole('textbox', { name: NAME });
  await expect(name).toHaveValue('Linh Pham');
  await name.fill('Linh P.');
  await expect(page.getByText('1 unsaved change')).toBeVisible();
  await expect(page.getByText('— display name changed')).toBeVisible();
  await discardButton(page).click();
  await expect(name).toHaveValue('Linh Pham');
  await expect(page.getByText('unsaved change')).toHaveCount(0);

  await name.fill('Linh P.');
  await saveButton(page).click();
  expect(await sentBody(page, 'PUT', '/me')).toEqual({ full_name: 'Linh P.' });
  await expect(page.getByText('Display name saved')).toBeVisible();
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  // The session still holds the profile it cached at sign-in: the saved name must survive the next requests.
  await section(page, 'Privacy').click();
  await expect(heading(page, 'Privacy')).toBeVisible();
  await expect(sidebar(page).getByText('Linh P.', { exact: true })).toBeVisible();
  await expect(sidebar(page).getByText('Linh Pham', { exact: true })).toHaveCount(0);

  // An empty name falls back to the username.
  await section(page, 'Profile').click();
  await page.getByRole('textbox', { name: NAME }).fill('');
  await saveButton(page).click();
  await expect.poll(async () => (await received(page, 'PUT', '/me')).at(-1)?.body).toEqual({ full_name: '' });
  await expect(sidebar(page).getByText('linh', { exact: true })).toBeVisible();
});

test('saves the display name with the keyboard shortcut and with Enter', async ({ page }) => {
  await open(page, '/settings/profile');
  const name = page.getByRole('textbox', { name: NAME });
  await name.fill('Linh P.');
  await page.keyboard.press('Control+s');
  expect(await sentBody(page, 'PUT', '/me')).toEqual({ full_name: 'Linh P.' });
  await expect(page.getByText('Display name saved')).toBeVisible();

  await name.fill('Linh Q.');
  await name.press('Enter');
  await expect.poll(async () => (await received(page, 'PUT', '/me')).at(-1)?.body).toEqual({ full_name: 'Linh Q.' });
});

test('says which keys save, on the Save button', async ({ page }) => {
  await open(page, '/settings/profile');
  await page.getByRole('textbox', { name: NAME }).fill('Linh P.');
  await expect(saveButton(page)).toHaveAttribute('aria-keyshortcuts', 'Control+S Meta+S');
  await saveButton(page).hover();
  await expect(page.getByRole('tooltip')).toHaveText('Save changes (Ctrl+S)');
});

test('shows the name Identity has, not the one the session cached', async ({ page }) => {
  await open(page, '/settings/privacy');
  await expect(heading(page, 'Privacy')).toBeVisible();
  await expect(sidebar(page).getByText('Linh Pham', { exact: true })).toBeVisible();
  await page.evaluate(() => (window as unknown as { __setServerName: (name: string) => void }).__setServerName('Linh Pham-Nguyen'));
  await section(page, 'Profile').click();
  await expect(page.getByRole('textbox', { name: NAME })).toHaveValue('Linh Pham-Nguyen');
  await expect(sidebar(page).getByText('Linh Pham-Nguyen', { exact: true })).toBeVisible();
});

test('refuses a display name that is too long', async ({ page }) => {
  await open(page, '/settings/profile');
  const name = page.getByRole('textbox', { name: NAME });
  await name.fill('x'.repeat(256));
  // The message is shown once and announced once more by a live region: the first is the one on screen.
  await expect(page.getByText('Use at most 255 characters.').first()).toBeVisible();
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(saveButton(page)).toBeDisabled();
  // Neither the shortcut nor Enter sends it.
  await page.keyboard.press('Control+s');
  await name.press('Enter');
  expect(await received(page, 'PUT', '/me')).toHaveLength(0);
  // Shortening it clears the message and lets it be saved.
  await name.fill('x'.repeat(255));
  await expect(page.getByText('Use at most 255 characters.')).toHaveCount(0);
  await expect(saveButton(page)).toBeEnabled();
});

test('keeps the name and says so in the bar when it cannot be saved, then saves on the next try', async ({ page }) => {
  await open(page, '/settings/profile', { failWrites: true });
  const name = page.getByRole('textbox', { name: NAME });
  const failure = page.getByRole('alert').filter({ hasText: 'Couldn’t save that change. Try again.' });
  await name.fill('Linh P.');
  await saveButton(page).click();
  await expect(failure).toBeVisible();
  // Nothing was lost: the change is still waiting, and Save can be tried again.
  await expect(page.getByText('1 unsaved change')).toBeVisible();
  await expect(name).toHaveValue('Linh P.');
  await expect(saveButton(page)).toBeEnabled();
  expect(await received(page, 'PUT', '/me')).toHaveLength(1);
  // Editing again takes the message away, since it was about the last try.
  await name.fill('Linh Q.');
  await expect(failure).toHaveCount(0);
  await identity(page, { failWrites: false });
  await saveButton(page).click();
  await expect(page.getByText('Display name saved')).toBeVisible();
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  expect(await sentBody(page, 'PUT', '/me')).toEqual({ full_name: 'Linh Q.' });
});

test('shows that it is saving while the request is out, and does not send twice', async ({ page }) => {
  await open(page, '/settings/profile');
  await page.getByRole('textbox', { name: NAME }).fill('Linh P.');
  await identity(page, { hold: true });
  await saveButton(page).click();
  await expect(saveButton(page)).toHaveAttribute('aria-busy', 'true');
  await expect(page.getByText('Saving…')).toBeVisible();
  await expect(discardButton(page)).toBeDisabled();
  // The shortcut and Enter while it is out do not send it again.
  await page.keyboard.press('Control+s');
  await page.getByRole('textbox', { name: NAME }).press('Enter');
  await expect.poll(async () => (await received(page, 'PUT', '/me')).length).toBe(1);
  await releaseWrites(page);
  await expect(page.getByText('Display name saved')).toBeVisible();
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  expect(await received(page, 'PUT', '/me')).toHaveLength(1);
});

test('saves clock, week start and language as they change and applies them across the app', async ({ page }) => {
  await open(page, '/settings/time');
  await expect(heading(page, 'Time & location')).toBeVisible();

  await pick(page.getByRole('radio', { name: '12-hour' }));
  expect(await sentBody(page, 'PATCH', '/users/me/settings')).toEqual({ hour_cycle: 'h12' });
  await expect(page.getByRole('radio', { name: '12-hour · 2:30 pm' })).toBeChecked();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();

  await page.getByRole('combobox', { name: 'Week starts on' }).click();
  await page.getByRole('option', { name: 'Sunday' }).click();
  await expect.poll(async () => (await settingsRequests(page)).at(-1)?.body).toEqual({ week_start: 7 });
  await expect(page.getByRole('combobox', { name: 'Week starts on' })).toContainText('Sunday');

  await page.getByRole('combobox', { name: 'Language' }).click();
  await page.getByRole('option', { name: 'Tiếng Việt' }).click();
  await expect.poll(async () => (await settingsRequests(page)).at(-1)?.body).toEqual({ locale: 'vi' });
  // The whole app follows: the list pane, the page header and the sidebar.
  await expect(heading(page, 'Thời gian & vị trí')).toBeVisible();
  await expect(sidebar(page)).toContainText('Lịch');
  await expect(page.getByRole('radio', { name: '12 giờ' })).toBeChecked();
  await expect(page.getByRole('radio', { name: '12 giờ · 2:30 CH' })).toBeChecked();
  await expect(page.getByRole('combobox', { name: 'Tuần bắt đầu vào' })).toContainText('Chủ Nhật');

  // Each change is its own PATCH, and nothing but the changed field is sent.
  const patches = (await settingsRequests(page)).map((request) => request.body);
  expect(patches).toEqual([{ hour_cycle: 'h12' }, { week_start: 7 }, { locale: 'vi' }]);

  // The session's cached profile is stale: later requests must not undo what was saved.
  await section(page, 'Quyền riêng tư').click();
  await expect(heading(page, 'Quyền riêng tư')).toBeVisible();
  await section(page, 'Thời gian & vị trí').click();
  await expect(page.getByRole('radio', { name: '12 giờ' })).toBeChecked();
  await expect(page.getByRole('combobox', { name: 'Ngôn ngữ' })).toContainText('Tiếng Việt');

  // Going back to the device's language sends null.
  await page.getByRole('combobox', { name: 'Ngôn ngữ' }).click();
  await page.getByRole('option', { name: /Theo thiết bị/ }).click();
  await expect.poll(async () => (await settingsRequests(page)).at(-1)?.body).toEqual({ locale: null });
  await expect(heading(page, 'Time & location')).toBeVisible();
});

test('reads the account settings from Identity when the page opens, not only from the cached session', async ({ page }) => {
  await open(page, '/settings/profile');
  await expect(heading(page, 'Profile')).toBeVisible();
  // Another device changed the clock after this session cached the profile.
  await page.evaluate(() => (window as unknown as { __setServerSettings: (changes: object) => void }).__setServerSettings({ hour_cycle: 'h12', week_start: 6 }));
  await section(page, 'Time & location').click();
  await expect(page.getByRole('radio', { name: '12-hour' })).toBeChecked();
  await expect(page.getByRole('combobox', { name: 'Week starts on' })).toContainText('Saturday');
  expect((await received(page, 'GET', '/users/me/settings')).length).toBeGreaterThan(0);
  expect(await settingsRequests(page)).toHaveLength(0);
});

test('puts back the previous value when a setting cannot be saved', async ({ page }) => {
  await open(page, '/settings/time');
  await expect(heading(page, 'Time & location')).toBeVisible();
  await identity(page, { failWrites: true });
  await pick(page.getByRole('radio', { name: '12-hour' }));
  await expect(toast(page, 'Couldn’t save that change. Try again.')).toBeVisible();
  await expect(page.getByRole('radio', { name: '24-hour' })).toBeChecked();
  await expect(page.getByRole('radio', { name: '24-hour · 14:30' })).toBeChecked();
  expect((await settingsRequests(page)).map((request) => request.body)).toEqual([{ hour_cycle: 'h12' }]);
});

test('edits the time zone and place, validates them, and saves with the bar', async ({ page }) => {
  await open(page, '/settings/time');
  await expect(heading(page, 'Time & location')).toBeVisible();

  // The device is in Berlin, the stored zone is Ho Chi Minh City: offer the device's zone.
  await expect(page.getByText(/^This device says Europe\/Berlin \(GMT\+[12]\)\.$/)).toBeVisible();
  await page.getByRole('button', { name: 'Use it' }).click();
  await expect(zoneButton(page)).toContainText('Europe/Berlin');
  await expect(page.getByText('This device says')).toHaveCount(0);
  await expect(page.getByText('1 unsaved change')).toBeVisible();
  await expect(page.getByText('— time zone changed')).toBeVisible();

  await page.getByRole('textbox', { name: 'Region or state' }).fill('Berlin');
  await page.getByRole('textbox', { name: 'City' }).fill('Mitte<');
  await expect(page.getByText('City: letters, digits, spaces and . , ’ - ( ) / only.').first()).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'City' })).toHaveAttribute('aria-invalid', 'true');
  await expect(saveButton(page)).toBeDisabled();
  await page.getByRole('textbox', { name: 'City' }).fill('Mitte');
  await expect(page.getByText('3 unsaved changes')).toBeVisible();
  await expect(page.getByText('— time zone, region and city changed')).toBeVisible();
  await expect(saveButton(page)).toBeEnabled();
  await saveButton(page).click();

  expect(await sentBody(page, 'PUT', '/users/me/preferences')).toEqual({ timezone: 'Europe/Berlin', region: 'Berlin', city: 'Mitte' });
  await expect(toast(page, 'Time & location saved')).toBeVisible();
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'City' })).toHaveValue('Mitte');

  // Choosing another zone by searching the list: the picker opens it, and typing narrows it.
  await zoneButton(page).click();
  await expect(page.getByRole('option').first()).toBeVisible();
  await listSearch(page).fill('new york');
  await page.getByRole('option', { name: /America\/New York/ }).click();
  await expect(listSearch(page)).toHaveCount(0);
  await expect(zoneButton(page)).toContainText('America/New York');
  await saveButton(page).click();
  await expect.poll(async () => (await received(page, 'PUT', '/users/me/preferences')).at(-1)?.body).toEqual({ timezone: 'America/New_York' });

  // Another country is chosen from a searchable list too.
  await countryButton(page).click();
  await listSearch(page).fill('Japan');
  await page.getByRole('option', { name: 'Japan' }).click();
  await expect(countryButton(page)).toContainText('Japan');
  await expect(page.getByText('— country changed')).toBeVisible();
  await saveButton(page).click();
  await expect.poll(async () => (await received(page, 'PUT', '/users/me/preferences')).at(-1)?.body).toEqual({ country: 'JP' });

  // Clearing the country clears it.
  await page.getByRole('button', { name: 'Clear Country' }).click();
  await expect(page.getByText('1 unsaved change')).toBeVisible();
  await saveButton(page).click();
  await expect.poll(async () => (await received(page, 'PUT', '/users/me/preferences')).at(-1)?.body).toEqual({ country: null });
});

test('opens the zone list from the picker, and leaves the zone alone on Escape or when the same zone is chosen', async ({ page }) => {
  await open(page, '/settings/time');
  await expect(heading(page, 'Time & location')).toBeVisible();

  await zoneButton(page).click();
  await expect(listSearch(page)).toBeVisible();
  await expect(page.getByRole('option').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(listSearch(page)).toHaveCount(0);
  await expect(zoneButton(page)).toContainText('Asia/Ho Chi Minh');
  await expect(zoneButton(page)).toBeFocused();
  await expect(page.getByText('unsaved change')).toHaveCount(0);

  // Choosing the zone that is already stored is not a change.
  await zoneButton(page).click();
  await listSearch(page).fill('ho chi');
  await page.getByRole('option', { name: /Asia\/Ho Chi Minh/ }).click();
  await expect(listSearch(page)).toHaveCount(0);
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  // A search that finds nothing says so.
  await zoneButton(page).click();
  await listSearch(page).fill('atlantis');
  // The message is on screen once and announced once more by a live region.
  await expect(page.getByText('No time zone matches.').first()).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await received(page, 'PUT', '/users/me/preferences')).toHaveLength(0);
});

test('keeps what was typed and says so in the bar when the zone and place cannot be saved', async ({ page }) => {
  await open(page, '/settings/time', { failWrites: true });
  await page.getByRole('textbox', { name: 'Region or state' }).fill('Mekong');
  await saveButton(page).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Couldn’t save that change. Try again.' })).toBeVisible();
  await expect(page.getByText('1 unsaved change')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Region or state' })).toHaveValue('Mekong');
  await identity(page, { failWrites: false });
  await saveButton(page).click();
  await expect(toast(page, 'Time & location saved')).toBeVisible();
  await expect(page.getByText('unsaved change')).toHaveCount(0);
});

test('discards zone and place edits with Discard', async ({ page }) => {
  await open(page, '/settings/time');
  await page.getByRole('button', { name: 'Use it' }).click();
  await page.getByRole('textbox', { name: 'City' }).fill('Mitte');
  await expect(page.getByText('2 unsaved changes')).toBeVisible();
  await discardButton(page).click();
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  await expect(zoneButton(page)).toContainText('Asia/Ho Chi Minh');
  await expect(page.getByRole('textbox', { name: 'City' })).toHaveValue('Ho Chi Minh City');
  expect(await received(page, 'PUT', '/users/me/preferences')).toHaveLength(0);
});

test('saves the time zone and place with the keyboard shortcut', async ({ page }) => {
  await open(page, '/settings/time');
  await page.getByRole('textbox', { name: 'Region or state' }).fill('Mekong');
  await expect(page.getByText('1 unsaved change')).toBeVisible();
  await page.keyboard.press('Control+s');
  expect(await sentBody(page, 'PUT', '/users/me/preferences')).toEqual({ region: 'Mekong' });
  await expect(page.getByText('unsaved change')).toHaveCount(0);
});

test('offers the time zone but not the place until the place is shared', async ({ page }) => {
  await open(page, '/settings/time', { consent: 'timezone-only' });
  await expect(heading(page, 'Time & location')).toBeVisible();
  await expect(zoneButton(page)).toContainText('Asia/Ho Chi Minh');
  await expect(zoneButton(page)).toBeEnabled();
  await expect(page.getByText('You’re not sharing your location')).toBeVisible();
  await expect(page.getByText('Not shared', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'City' })).toHaveCount(0);
  await expect(countryButton(page)).toHaveCount(0);
  await page.getByRole('link', { name: 'Open Privacy' }).click();
  await expect(heading(page, 'Privacy')).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Share an approximate location' })).not.toBeChecked();
});

test('says the time zone is not shared before any choice, and where to change that', async ({ page }) => {
  await open(page, '/settings/time', { consent: 'none' });
  // The first-use question opens over every screen; closing it records nothing.
  await expect(page.getByRole('dialog', { name: /Help the assistant answer for where you are/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('You’re not sharing your time zone')).toBeVisible();
  await expect(page.getByText('You’re not sharing your location')).toBeVisible();
  await expect(page.getByText('Not shared', { exact: true })).toHaveCount(2);
  await expect(zoneButton(page)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Open Privacy' })).toHaveCount(2);
  // The clock and the week start do not depend on sharing: they still work.
  await pick(page.getByRole('radio', { name: '12-hour' }));
  expect(await sentBody(page, 'PATCH', '/users/me/settings')).toEqual({ hour_cycle: 'h12' });
});

test('follows the theme, transparency and sidebar choices on this device', async ({ page }) => {
  await open(page, '/settings/appearance');
  await expect(heading(page, 'Appearance')).toBeVisible();
  const root = page.locator('html');
  const choice = (name: string) => page.getByRole('radio', { name });
  const transparency = page.getByRole('switch', { name: 'Reduce transparency' });
  await expect(choice('Match system')).toBeChecked();
  await expect(page.getByText('now: Light')).toBeVisible();
  await expect(root).toHaveAttribute('data-theme', 'light');

  await pick(choice('Dark'));
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await expect(choice('Dark')).toBeChecked();
  await pick(choice('Light'));
  await expect(root).toHaveAttribute('data-theme', 'light');
  await pick(choice('Dark'));

  await expect(transparency).not.toBeChecked();
  await flip(transparency);
  await expect(root).toHaveAttribute('data-transparency', 'reduce');
  await expect(transparency).toBeChecked();
  await flip(transparency);
  await expect(root).toHaveAttribute('data-transparency', 'default');

  // The choice is kept on this device, and nothing is sent to Identity.
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('kai.preferences') ?? '{}').state);
  expect(stored).toMatchObject({ theme: 'dark', transparency: 'default', sidebarOpen: true });
  expect((await received(page)).filter((request) => request.method !== 'GET')).toEqual([]);

  await flip(page.getByRole('switch', { name: 'Show the sidebar' }));
  await expect(page.getByRole('button', { name: 'Show sidebar' })).toBeVisible();
  await page.getByRole('button', { name: 'Show sidebar' }).click();
  await expect(page.getByRole('switch', { name: 'Show the sidebar' })).toBeChecked();

  await pick(choice('Match system'));
  await expect(root).toHaveAttribute('data-theme', 'light');
});

test('keeps the theme choice radio-like: arrow keys move it, and each group is named', async ({ page }) => {
  await open(page, '/settings/appearance');
  const light = page.getByRole('radio', { name: 'Light' });
  await expect(page.getByRole('radio', { name: 'Match system' })).toHaveAccessibleDescription('now: Light');
  await expect(page.getByRole('radiogroup', { name: 'Theme' })).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'Chat text size' })).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'Motion' })).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Reduce transparency' })).toHaveAccessibleDescription(/no translucent surfaces/);
  await light.focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('radio', { name: 'Dark' })).toBeChecked();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('sets the chat text size and motion on this device, and shows them in the preview', async ({ page }) => {
  await open(page, '/settings/appearance');
  const root = page.locator('html');
  // The sample is written in the text type that sets each size: compact 12, default 16 and large 20 px.
  const preview = page.getByRole('group', { name: 'Preview' }).getByText(/^Three suppliers need attention this week\./);
  await expect(page.getByRole('radio', { name: 'Default' })).toBeChecked();
  await expect(root).toHaveAttribute('data-text-size', 'default');
  await expect(preview).toHaveCSS('font-size', '16px');

  await pick(page.getByRole('radio', { name: 'Large' }));
  await expect(root).toHaveAttribute('data-text-size', 'large');
  await expect(preview).toHaveCSS('font-size', '20px');
  await pick(page.getByRole('radio', { name: 'Compact' }));
  await expect(root).toHaveAttribute('data-text-size', 'compact');
  await expect(preview).toHaveCSS('font-size', '12px');

  await expect(page.getByRole('radio', { name: 'Follow my system setting' })).toBeChecked();
  await expect(root).toHaveAttribute('data-motion', 'follow');
  await pick(page.getByRole('radio', { name: 'Always reduce motion' }));
  await expect(root).toHaveAttribute('data-motion', 'reduce');

  // Both are kept on this device, and nothing is sent to Identity.
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('kai.preferences') ?? '{}').state);
  expect(stored).toMatchObject({ textSize: 'compact', motion: 'reduce' });
  expect((await received(page)).filter((request) => request.method !== 'GET')).toEqual([]);

  // They are still there after a reload (the fixture's session starts signed out again).
  await page.reload();
  await page.getByRole('button', { name: 'Sign in with your browser' }).click();
  await expect(page.getByRole('radio', { name: 'Compact' })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Always reduce motion' })).toBeChecked();
  await expect(root).toHaveAttribute('data-text-size', 'compact');
});

test('stages a privacy change until it is saved, and Discard undoes it', async ({ page }) => {
  await open(page, '/settings/privacy');
  const place = page.getByRole('switch', { name: 'Share an approximate location' });
  await expect(place).toBeChecked();
  await expect(page.getByText('unsaved change')).toHaveCount(0);

  await flip(place);
  await expect(place).not.toBeChecked();
  await expect(page.getByText('1 unsaved change')).toBeVisible();
  await expect(page.getByText('— location sharing turned off')).toBeVisible();
  // Nothing is sent until Save, and the saved record still says what is true.
  expect(await received(page, 'POST', '/users/me/consent')).toHaveLength(0);
  await expect(page.getByText('Sharing on')).toBeVisible();

  // Switching it back clears the change on its own.
  await flip(place);
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  await flip(place);
  await discardButton(page).click();
  await expect(place).toBeChecked();
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  expect(await received(page, 'POST', '/users/me/consent')).toHaveLength(0);
});

test('grants and revokes each category, and deletes the stored data', async ({ page }) => {
  await open(page, '/settings/privacy');
  await expect(heading(page, 'Privacy')).toBeVisible();
  const zone = page.getByRole('switch', { name: 'Share my time zone' });
  const place = page.getByRole('switch', { name: 'Share an approximate location' });
  await expect(zone).toBeChecked();
  await expect(place).toBeChecked();
  await expect(page.getByText('Dates and times in answers use your local time (Asia/Ho_Chi_Minh).')).toBeVisible();
  await expect(page.getByText('Sharing on', { exact: true })).toBeVisible();

  // Revoke the location: it holds values, so the person confirms first. The time zone is kept as it was.
  await flip(place);
  await saveButton(page).click();
  const stop = page.getByRole('alertdialog', { name: 'Stop sharing your location?' });
  await expect(stop).toBeVisible();
  await stop.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(stop).toBeHidden();
  expect(await sentBody(page, 'POST', '/users/me/consent')).toEqual({
    version: 'v1', data_source: 'browser', categories: { timezone: true, location: false },
    timezone: 'Asia/Ho_Chi_Minh', country: null, region: null, city: null,
  });
  await expect(place).not.toBeChecked();
  await expect(zone).toBeChecked();
  await expect(toast(page, 'Location no longer shared')).toBeVisible();
  await expect(page.getByText('unsaved change')).toHaveCount(0);

  // Grant it again: nothing is stored, so there is nothing to confirm, and the assistant sees nothing yet.
  await flip(place);
  await expect(page.getByText('— location sharing turned on')).toBeVisible();
  await saveButton(page).click();
  await expect(place).toBeChecked();
  await expect.poll(async () => (await received(page, 'POST', '/users/me/consent')).length).toBe(2);
  expect((await received(page, 'POST', '/users/me/consent')).at(-1)!.body).toEqual({
    version: 'v1', data_source: 'manual', categories: { timezone: true, location: true },
    timezone: 'Asia/Ho_Chi_Minh', country: null, region: null, city: null,
  });
  await expect(page.getByText('Nothing entered yet.')).toBeVisible();
  await page.getByRole('link', { name: 'Add it in Time & location' }).click();
  await expect(heading(page, 'Time & location')).toBeVisible();
  await section(page, 'Privacy').click();

  // Revoke the time zone.
  await flip(zone);
  await saveButton(page).click();
  const stopZone = page.getByRole('alertdialog', { name: 'Stop sharing your time zone?' });
  await stopZone.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(stopZone).toBeHidden();
  await expect.poll(async () => (await received(page, 'POST', '/users/me/consent')).length).toBe(3);
  expect((await received(page, 'POST', '/users/me/consent')).at(-1)!.body).toEqual({
    version: 'v1', data_source: 'manual', categories: { timezone: false, location: true },
    timezone: null, country: null, region: null, city: null,
  });
  await expect(zone).not.toBeChecked();

  // Delete everything.
  await page.getByRole('button', { name: 'Delete my data' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete your time zone and location?' });
  await confirm.getByRole('button', { name: 'Delete my data' }).click();
  await expect(confirm).toBeHidden();
  await expect.poll(async () => (await received(page, 'DELETE', '/users/me/preferences')).length).toBe(1);
  await expect(page.getByText('Choice not recorded yet')).toBeVisible();
  await expect(page.getByText('You haven’t chosen yet')).toBeVisible();
  await expect(page.getByText('Not sharing', { exact: true })).toBeVisible();
  // Deleting must not bring the consent dialog back during this session.
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('cancels stopping to share, and keeps the change waiting', async ({ page }) => {
  await open(page, '/settings/privacy');
  const place = page.getByRole('switch', { name: 'Share an approximate location' });
  await flip(place);
  await saveButton(page).click();
  const stop = page.getByRole('alertdialog', { name: 'Stop sharing your location?' });
  await stop.getByRole('button', { name: 'Cancel' }).click();
  await expect(stop).toBeHidden();
  await expect(page.getByText('1 unsaved change')).toBeVisible();
  await expect(place).not.toBeChecked();
  expect(await received(page, 'POST', '/users/me/consent')).toHaveLength(0);
});

test('saves several privacy changes as one choice, and says so', async ({ page }) => {
  await open(page, '/settings/privacy', { consent: 'timezone-only' });
  const zone = page.getByRole('switch', { name: 'Share my time zone' });
  const place = page.getByRole('switch', { name: 'Share an approximate location' });
  await expect(zone).toBeChecked();
  await expect(place).not.toBeChecked();

  await flip(zone);
  await flip(place);
  await expect(page.getByText('2 unsaved changes')).toBeVisible();
  await expect(page.getByText('— time zone sharing turned off and location sharing turned on')).toBeVisible();
  await saveButton(page).click();
  // The time zone holds a value, so the person confirms the loss of it once for the whole choice.
  const stop = page.getByRole('alertdialog', { name: 'Stop sharing your time zone?' });
  await stop.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(stop).toBeHidden();

  expect(await received(page, 'POST', '/users/me/consent')).toHaveLength(1);
  expect(await sentBody(page, 'POST', '/users/me/consent')).toEqual({
    version: 'v1', data_source: 'manual', categories: { timezone: false, location: true },
    timezone: null, country: null, region: null, city: null,
  });
  await expect(toast(page, 'Your choices were saved')).toBeVisible();
  await expect(zone).not.toBeChecked();
  await expect(place).toBeChecked();
  await expect(page.getByText('unsaved change')).toHaveCount(0);
});

test('saves a privacy change with the keyboard shortcut', async ({ page }) => {
  await open(page, '/settings/privacy', { consent: 'timezone-only' });
  await flip(page.getByRole('switch', { name: 'Share an approximate location' }));
  await page.keyboard.press('Control+s');
  // Nothing was stored for the location, so there is no question to answer first.
  expect(await sentBody(page, 'POST', '/users/me/consent')).toEqual({
    version: 'v1', data_source: 'manual', categories: { timezone: true, location: true },
    timezone: 'Asia/Ho_Chi_Minh', country: null, region: null, city: null,
  });
  await expect(toast(page, /^Location shared$/)).toBeVisible();
});

test('says so in the bar when a privacy change cannot be saved, and keeps it', async ({ page }) => {
  await open(page, '/settings/privacy', { consent: 'timezone-only', failWrites: true });
  const place = page.getByRole('switch', { name: 'Share an approximate location' });
  await flip(place);
  await saveButton(page).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Couldn’t update your choice. Try again.' })).toBeVisible();
  await expect(page.getByText('1 unsaved change')).toBeVisible();
  await expect(place).toBeChecked();
  await identity(page, { failWrites: false });
  await saveButton(page).click();
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  await expect(place).toBeChecked();
  expect(await received(page, 'POST', '/users/me/consent')).toHaveLength(2);
});

test('keeps what is on screen true when a consent change is refused as out of date', async ({ page }) => {
  await open(page, '/settings/privacy', { staleOnce: true });
  const zone = page.getByRole('switch', { name: 'Share my time zone' });
  await expect(zone).toBeChecked();
  await flip(zone);
  await saveButton(page).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Stop sharing' }).click();
  await expect(page.getByRole('alertdialog').getByText('Couldn’t update your choice. Try again.')).toBeVisible();
  // Nothing was saved: the change is still waiting, and the page says so instead of showing it as done.
  await expect(page.getByText('1 unsaved change')).toBeVisible();
  await expect(page.getByText('Sharing on', { exact: true })).toBeVisible();
  // The dialog is still open: trying again works, because the version was read again.
  await page.getByRole('alertdialog').getByRole('button', { name: 'Stop sharing' }).click();
  await expect(page.getByRole('alertdialog')).toBeHidden();
  await expect(zone).not.toBeChecked();
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  expect(await received(page, 'POST', '/users/me/consent')).toHaveLength(2);
});

test.describe('first-use consent', () => {
  const dialog = (page: Page) => page.getByRole('dialog', { name: /Help the assistant answer for where you are/ });

  test('asks once after sign-in and records "Share time zone only"', async ({ page }) => {
    await open(page, '/chat', { consent: 'none' });
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page)).toContainText('Before you start');
    await expect(dialog(page)).toContainText('Never collected:');
    await expect(dialog(page).getByRole('button', { name: 'Close' })).toHaveCount(0);
    // The board puts the chip under the heading, so the dialog's name is the question alone.
    await expect(dialog(page).getByRole('heading', { name: 'Help the assistant answer for where you are', exact: true })).toBeVisible();
    await dialog(page).getByRole('button', { name: 'Share time zone only' }).click();

    expect(await sentBody(page, 'POST', '/users/me/consent')).toEqual({
      version: 'v1', data_source: 'browser', categories: { timezone: true, location: false },
      timezone: 'Europe/Berlin', country: null, region: null, city: null,
    });
    await expect(dialog(page)).toBeHidden();
    await expect(toast(page, 'Your choice was saved')).toBeVisible();

    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('menuitem', { name: 'Settings' }).click();
    await section(page, 'Privacy').click();
    await expect(page.getByRole('switch', { name: 'Share my time zone' })).toBeChecked();
    await expect(page.getByRole('switch', { name: 'Share an approximate location' })).not.toBeChecked();
    await expect(page.getByText('Choice recorded 05/10/2026 · terms v1 · up to date')).toBeVisible();
    await expect(page.getByText('Dates and times in answers use your local time (Europe/Berlin).')).toBeVisible();
    expect(await received(page, 'POST', '/users/me/consent')).toHaveLength(1);
  });

  test('records "Don’t share" as a choice, so it is not asked again', async ({ page }) => {
    await open(page, '/chat', { consent: 'none' });
    await dialog(page).getByRole('button', { name: 'Don’t share' }).click();
    expect(await sentBody(page, 'POST', '/users/me/consent')).toEqual({
      version: 'v1', data_source: 'browser', categories: { timezone: false, location: false },
      timezone: null, country: null, region: null, city: null,
    });
    await expect(dialog(page)).toBeHidden();
    await page.goto('/#/settings/privacy');
    await expect(heading(page, 'Privacy')).toBeVisible();
    await expect(page.getByRole('switch', { name: 'Share my time zone' })).not.toBeChecked();
    await expect(page.getByText('Not sharing', { exact: true })).toBeVisible();
    await expect(page.getByText('You haven’t chosen yet')).toHaveCount(0);
  });

  test('lets the person choose what to share, with a typed place', async ({ page }) => {
    await open(page, '/chat', { consent: 'none' });
    await dialog(page).getByRole('button', { name: 'Customize' }).click();
    const form = page.getByRole('dialog', { name: 'Choose what to share' });
    await expect(form).toBeVisible();
    await expect(form.getByText('Detected: Europe/Berlin')).toBeVisible();
    await expect(form.getByRole('switch', { name: 'Share my time zone' })).toBeChecked();
    await expect(form.getByRole('switch', { name: 'Share an approximate location' })).not.toBeChecked();
    // The place fields are not there until the location is switched on.
    await expect(form.getByRole('textbox', { name: 'City' })).toHaveCount(0);

    await flip(form.getByRole('switch', { name: 'Share an approximate location' }));
    await expect(form.getByRole('textbox', { name: 'City' })).toBeVisible();
    await form.getByRole('textbox', { name: 'City' }).fill('Hà Nội<');
    await expect(form.getByText('City: letters, digits, spaces and . , ’ - ( ) / only.').first()).toBeVisible();
    await expect(form.getByRole('button', { name: 'Save my choice' })).toBeDisabled();
    await form.getByRole('textbox', { name: 'City' }).fill('Hà Nội');
    await countryButton(form).click();
    await listSearch(page).fill('Viet');
    await page.getByRole('option', { name: 'Vietnam' }).click();
    await expect(countryButton(form)).toContainText('Vietnam');
    await expect(form.getByRole('button', { name: 'Save my choice' })).toBeEnabled();
    await form.getByRole('button', { name: 'Save my choice' }).click();

    expect(await sentBody(page, 'POST', '/users/me/consent')).toEqual({
      version: 'v1', data_source: 'manual', categories: { timezone: true, location: true },
      timezone: 'Europe/Berlin', country: 'VN', region: null, city: 'Hà Nội',
    });
    await expect(form).toBeHidden();
    await expect(toast(page, 'Your choice was saved')).toBeVisible();
  });

  test('saves from the keyboard with Enter in a place field, and sends nothing typed when the location is off', async ({ page }) => {
    await open(page, '/chat', { consent: 'none' });
    await dialog(page).getByRole('button', { name: 'Customize' }).click();
    const form = page.getByRole('dialog', { name: 'Choose what to share' });
    // Typed, then switched off again: the place is not sent.
    await flip(form.getByRole('switch', { name: 'Share an approximate location' }));
    await form.getByRole('textbox', { name: 'City' }).fill('Hà Nội');
    await flip(form.getByRole('switch', { name: 'Share an approximate location' }));
    await expect(form.getByRole('textbox', { name: 'City' })).toHaveCount(0);
    await flip(form.getByRole('switch', { name: 'Share an approximate location' }));
    await form.getByRole('textbox', { name: 'City' }).fill('Huế');
    await form.getByRole('textbox', { name: 'City' }).press('Enter');
    expect(await sentBody(page, 'POST', '/users/me/consent')).toEqual({
      version: 'v1', data_source: 'manual', categories: { timezone: true, location: true },
      timezone: 'Europe/Berlin', country: null, region: null, city: 'Huế',
    });
    await expect(form).toBeHidden();
  });

  test('goes back from the choices to the question', async ({ page }) => {
    await open(page, '/chat', { consent: 'none' });
    await dialog(page).getByRole('button', { name: 'Customize' }).click();
    await page.getByRole('dialog', { name: 'Choose what to share' }).getByRole('button', { name: 'Back' }).click();
    await expect(dialog(page)).toBeVisible();
    expect(await received(page, 'POST', '/users/me/consent')).toHaveLength(0);
  });

  test('can be dismissed without blocking chat, and asked for again from Privacy', async ({ page }) => {
    await open(page, '/chat', { consent: 'none' });
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();
    // Nothing was recorded, and the person can type a message.
    expect(await received(page, 'POST', '/users/me/consent')).toHaveLength(0);
    const composer = page.getByRole('combobox', { name: 'Message kAI' });
    await composer.fill('Hello there');
    await expect(composer).toHaveText('Hello there');

    await page.keyboard.press('Control+,');
    await section(page, 'Privacy').click();
    await expect(page.getByText('You haven’t chosen yet')).toBeVisible();
    await expect(page.getByText('Choice not recorded yet')).toBeVisible();
    await page.getByRole('button', { name: 'Choose', exact: true }).click();
    await expect(dialog(page)).toBeVisible();
  });

  test('says on Privacy that the choice was made under older terms, and Review asks again', async ({ page }) => {
    await open(page, '/chat', { consent: 'outdated' });
    const updated = page.getByRole('dialog', { name: /We’ve updated what we ask/ });
    await expect(updated).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(updated).toBeHidden();
    expect(await received(page, 'POST', '/users/me/consent')).toHaveLength(0);

    await page.keyboard.press('Control+,');
    await section(page, 'Privacy').click();
    await expect(page.getByText('We’ve updated what we ask', { exact: true })).toBeVisible();
    await expect(page.getByText('Your choice was recorded under terms v0. Review it to continue under v1.')).toBeVisible();
    await expect(page.getByText(/terms v0 · out of date/)).toBeVisible();
    // The old choices still stand until the person answers.
    await expect(page.getByRole('switch', { name: 'Share my time zone' })).toBeChecked();

    await page.getByRole('button', { name: 'Review', exact: true }).click();
    await expect(updated).toBeVisible();
    await updated.getByRole('button', { name: 'Keep my choices' }).click();
    await expect(updated).toBeHidden();
    await expect(page.getByText(/terms v1 · up to date/)).toBeVisible();
    await expect(page.getByText('We’ve updated what we ask', { exact: true })).toHaveCount(0);
  });

  test('keeps the question open and says so when the choice cannot be saved', async ({ page }) => {
    await open(page, '/chat', { consent: 'none', failWrites: true });
    await dialog(page).getByRole('button', { name: 'Share time zone only' }).click();
    await expect(dialog(page).getByRole('alert').filter({ hasText: 'Your choice couldn’t be saved. Try again.' })).toBeVisible();
    await expect(dialog(page)).toBeVisible();
    await identity(page, { failWrites: false });
    await dialog(page).getByRole('button', { name: 'Share time zone only' }).click();
    await expect(dialog(page)).toBeHidden();
    expect(await received(page, 'POST', '/users/me/consent')).toHaveLength(2);
    await expect(toast(page, 'Your choice was saved')).toBeVisible();
  });

  test('does not close while the choice is being saved', async ({ page }) => {
    await open(page, '/chat', { consent: 'none' });
    await expect(dialog(page)).toBeVisible();
    await identity(page, { hold: true });
    await dialog(page).getByRole('button', { name: 'Share time zone only' }).click();
    await expect(dialog(page).getByRole('button', { name: 'Share time zone only' })).toHaveAttribute('aria-busy', 'true');
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeVisible();
    await releaseWrites(page);
    await expect(dialog(page)).toBeHidden();
    expect(await received(page, 'POST', '/users/me/consent')).toHaveLength(1);
  });

  test('asks again when the terms changed, and keeps the existing choices on request', async ({ page }) => {
    await open(page, '/chat', { consent: 'outdated' });
    const updated = page.getByRole('dialog', { name: /We’ve updated what we ask/ });
    await expect(updated).toBeVisible();
    await expect(updated).toContainText('Terms updated');
    await updated.getByRole('button', { name: 'Keep my choices' }).click();
    expect(await sentBody(page, 'POST', '/users/me/consent')).toEqual({
      version: 'v1', data_source: 'manual', categories: { timezone: true, location: true },
      timezone: 'Asia/Ho_Chi_Minh', country: 'VN', region: null, city: 'Ho Chi Minh City',
    });
    await expect(updated).toBeHidden();
  });

  test('does not ask again once a choice is recorded under the current terms', async ({ page }) => {
    await open(page, '/chat', { consent: 'timezone-only' });
    await expect(page.getByRole('combobox', { name: 'Message kAI' })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

test('opens from the gear menu, the shortcut and the palette, and keeps Sign out', async ({ page }) => {
  await open(page, '/chat');
  await expect(page.getByRole('combobox', { name: 'Message kAI' })).toBeVisible();

  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('menuitem', { name: /Keyboard shortcuts/ })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Settings' }).click();
  await expect(page).toHaveURL(/#\/settings\/profile$/);
  await expect(heading(page, 'Profile')).toBeVisible();

  await page.getByRole('link', { name: 'Chat', exact: true }).click();
  await expect(page).toHaveURL(/#\/chat/);
  await page.keyboard.press('Control+,');
  await expect(page).toHaveURL(/#\/settings\/profile$/);

  await page.getByRole('link', { name: 'Chat', exact: true }).click();
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox').fill('settings');
  await expect(page.getByRole('option', { name: /Go to Settings/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/settings\/profile$/);

  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in with your browser' })).toBeVisible();
});

test('lands on Profile whenever Settings is opened from the palette, even when the page is slow', async ({ page }) => {
  // Regression: with the page slowed down, the router applies two history changes before the first one has drawn. A
  // redirect that is the same element for both used to stay put and leave the address at #/settings with no section.
  // The loop must not wait for the screen between rounds: the next round starts while the last one is still drawing.
  test.setTimeout(120_000);
  await open(page, '/chat');
  await expect(page.getByRole('combobox', { name: 'Message kAI' })).toBeVisible();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  for (let round = 0; round < 8; round += 1) {
    await page.getByRole('link', { name: 'Chat', exact: true }).click();
    await expect(page).toHaveURL(/#\/chat/);
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: /^Search chats/ }).fill('settings');
    await expect(page.getByRole('option', { name: /Go to Settings/ })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page, `round ${round}`).toHaveURL(/#\/settings\/profile$/, { timeout: 6_000 });
  }
  await expect(heading(page, 'Profile')).toBeVisible({ timeout: 15_000 });
});

test('lists the same shortcuts in Settings and in the ? dialog', async ({ page }) => {
  await open(page, '/settings/keyboard');
  await expect(heading(page, 'Keyboard')).toBeVisible();
  // [row in Settings (SettingsKeyboard board), row in the ? dialog (DialogsChat board)]: the same keys, worded for each board.
  const shared = [
    ['Search and commands', 'Search and commands'],
    ['Go to Chat … Calendar', 'Go to Chat … Calendar'],
    ['New item on this screen', 'New item on this screen'],
    ['Save', 'Save changes'],
    ['Show or hide the sidebar', 'Show or hide the sidebar'],
    ['Settings', 'Open Settings'],
    ['Show this list', 'This list'],
    ['Send', 'Send'],
    ['New line', 'New line'],
    ['Stop the reply', 'Stop the reply'],
    ['Mention a document', 'Mention a document'],
  ];
  // The Keyboard board writes a range as "1 – 6" and the dialog as "1–6": the same keys.
  const written = async (keys: Locator) => (await keys.allTextContents()).join(' ').replace(/\s*–\s*/g, '–');
  // The rows of the five groups; the page header and the list pane also say "Settings".
  const groups = page.getByRole('region', { name: /^(Everywhere|Editors and dialogs|Calendar|Chat and composer|Lists and sidebars)$/ });
  const inSettings = new Map<string, string>();
  for (const [label] of shared) {
    const row = groups.getByRole('listitem').filter({ has: page.getByText(label, { exact: true }) });
    await expect(row, label).toBeVisible();
    inSettings.set(label, await written(row.locator('kbd')));
  }
  expect(inSettings.get('Settings')).toContain(',');

  await page.keyboard.press('?');
  const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(dialog).toBeVisible();
  for (const [settingsLabel, dialogLabel] of shared) {
    const row = dialog.getByText(dialogLabel, { exact: true }).locator('xpath=..');
    await expect(row, dialogLabel).toBeVisible();
    expect(await written(row.locator('kbd')), `${settingsLabel} / ${dialogLabel}`).toBe(inSettings.get(settingsLabel));
  }
});

test('shows the board’s five groups, and writes the keys for the platform that is chosen', async ({ page }) => {
  await open(page, '/settings/keyboard');
  for (const group of ['Everywhere', 'Editors and dialogs', 'Calendar', 'Chat and composer', 'Lists and sidebars']) {
    await expect(page.getByRole('region', { name: group })).toBeVisible();
  }
  // Rows for shortcuts the app does not have yet are not listed.
  await expect(page.getByText('Switch light / dark')).toHaveCount(0);
  await expect(page.getByText('Use a skill')).toHaveCount(0);
  const row = (label: string) => page.getByRole('main').getByRole('listitem').filter({ has: page.getByText(label, { exact: true }) });
  const palette = row('Search and commands').locator('kbd');
  const note = page.getByText('On Windows and Linux, ⌘ is Ctrl and ⌥ is Alt.');
  await expect(note).toBeVisible();

  // The test browser is Chromium on Linux: Ctrl. The toggle only changes how the keys are written.
  await expect(page.getByRole('radio', { name: 'Windows & Linux' })).toBeChecked();
  await expect(palette).toHaveText(['Ctrl', 'K']);
  await page.getByRole('radio', { name: 'macOS' }).click();
  await expect(page.getByRole('radio', { name: 'macOS' })).toBeChecked();
  await expect(palette).toHaveText(['⌘', 'K']);
  await expect(row('Day · Week · Month · Agenda').locator('kbd')).toHaveText(['D', 'W', 'M', 'A']);
  await page.getByRole('radio', { name: 'Windows & Linux' }).click();
  await expect(palette).toHaveText(['Ctrl', 'K']);
});

test('says so when settings cannot be loaded, and loads them on retry', async ({ page }) => {
  await open(page, '/settings/time', { failReads: true });
  await expect(page.getByRole('alert').filter({ hasText: 'Couldn’t load your settings.' })).toBeVisible();
  // The page keeps its header, so it is clear where the person is.
  await expect(heading(page, 'Time & location')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  await identity(page, { fail: false });
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(zoneButton(page)).toContainText('Asia/Ho Chi Minh');
  await expect(page.getByText('Couldn’t load your settings.')).toHaveCount(0);
});

test.describe('in a narrow window', () => {
  test.use({ viewport: { width: 720, height: 560 } });

  /** The visible fields stay inside the window: nothing is cut off at the right edge, and the page does not scroll sideways. */
  async function fits(page: Page, fields: Locator[]) {
    for (const field of fields) {
      await expect(field).toBeVisible();
      const box = (await field.boundingBox())!;
      expect(box.x + box.width, await field.evaluate((el) => el.outerHTML.slice(0, 80))).toBeLessThanOrEqual(720 - 8);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }

  test('keeps the profile fields and the save bar inside the window', async ({ page }) => {
    await open(page, '/settings/profile');
    await expect(heading(page, 'Profile')).toBeVisible();
    await fits(page, [page.getByRole('textbox', { name: NAME }), page.getByRole('textbox', { name: 'Username' }), page.getByRole('textbox', { name: 'Email' })]);
    await page.getByRole('textbox', { name: NAME }).fill('Linh P.');
    await expect(saveButton(page)).toBeInViewport();
    await expect(discardButton(page)).toBeInViewport();
    await expect(page.getByText('1 unsaved change')).toBeInViewport();
    await saveButton(page).click();
    await expect(page.getByText('Display name saved')).toBeVisible();
  });

  test('keeps the time, location and language fields inside the window', async ({ page }) => {
    await open(page, '/settings/time');
    await expect(heading(page, 'Time & location')).toBeVisible();
    await fits(page, [
      zoneButton(page), page.getByRole('combobox', { name: 'Week starts on' }), countryButton(page),
      page.getByRole('textbox', { name: 'Region or state' }), page.getByRole('textbox', { name: 'City' }), page.getByRole('combobox', { name: 'Language' }),
    ]);
    await page.getByRole('textbox', { name: 'City' }).fill('Mitte<');
    await expect(page.getByText('City: letters, digits, spaces and . , ’ - ( ) / only.').first()).toBeVisible();
    await expect(saveButton(page)).toBeInViewport();
    await expect(saveButton(page)).toBeDisabled();
  });

  test('keeps the keyboard list readable in one column', async ({ page }) => {
    await open(page, '/settings/keyboard');
    await expect(heading(page, 'Keyboard')).toBeVisible();
    await fits(page, [page.getByRole('region', { name: 'Everywhere' }), page.getByRole('region', { name: 'Calendar' })]);
    const everywhere = (await page.getByRole('region', { name: 'Everywhere' }).boundingBox())!;
    const calendar = (await page.getByRole('region', { name: 'Calendar' }).boundingBox())!;
    expect(calendar.x).toBe(everywhere.x);
  });
});
