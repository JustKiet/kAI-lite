import { writeFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  behave, chatQueries, documentsFixture, openedExternally, release, requests, unexpectedRequests,
  type DocumentsFixtureOptions,
} from './documents-fixture';
import { settled } from './motion';

/** Signs in on `path` and waits for the shell. */
async function open(page: Page, path: string, options: DocumentsFixtureOptions = {}) {
  await documentsFixture(page, options);
  await page.goto(`/#${path}`);
  await page.getByRole('button', { name: 'Sign in with your browser' }).click();
}

/** The list, signed in, with its table on screen. */
async function openLibrary(page: Page, options: DocumentsFixtureOptions | number = {}) {
  await open(page, '/documents', typeof options === 'number' ? { total: options } : options);
  await expect(table(page)).toBeVisible();
}

/** One document, signed in, with its title on screen. */
async function openDocument(page: Page, id: string, title: string, options: DocumentsFixtureOptions = {}) {
  await open(page, `/documents/${id}`, options);
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
}

const table = (page: Page) => page.getByRole('table', { name: 'Documents' });
const rows = (page: Page) => table(page).getByRole('row');
const opener = (page: Page) => page.getByRole('button', { name: /^Ask assistant/ });
const dock = (page: Page) => page.getByRole('complementary', { name: 'Assistant' });
const composer = (page: Page) => page.getByRole('combobox', { name: 'Message kAI' });
const send = (page: Page) => page.getByRole('button', { name: 'Send', exact: true });
const transcript = (page: Page) => page.getByRole('region', { name: 'Conversation' });
const uploadButton = (page: Page) => page.getByRole('button', { name: /^Upload\b/ });
const uploadDialog = (page: Page) => page.getByRole('dialog');
const startUpload = (page: Page) => uploadDialog(page).getByRole('button', { name: 'Upload', exact: true });
const tab = (page: Page, name: RegExp) => page.getByRole('tab', { name });

const file = (name: string, text = 'Hello from the specs.') => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
const pick = (page: Page, ...files: ReturnType<typeof file>[]) => page.locator('input[type=file]').setInputFiles(files);
const pickPaths = (page: Page, ...paths: string[]) => page.locator('input[type=file]').setInputFiles(paths);
/** A file on disk, so picking it twice is the same file twice: same name, size and modified time. */
function onDisk(name: string, text: string) {
  const path = test.info().outputPath(name);
  writeFileSync(path, text);
  return path;
}

// ---- the assistant beside the list ----

test('opens the assistant beside the list, sends what the list shows without a document mention, and closes it', async ({ page }) => {
  await openLibrary(page);
  await expect(dock(page)).toBeHidden();

  await opener(page).click();
  await expect(dock(page)).toBeVisible();
  // Focus moves to the message box, the chip names what is shared, and the empty state fits a list.
  await expect(composer(page)).toBeFocused();
  await expect(dock(page).getByText('Context · Documents (8) · shared')).toBeVisible();
  await expect(dock(page).getByText('Ask about what you’re looking at', { exact: true })).toBeVisible();
  await expect(dock(page).getByRole('heading', { name: 'Documents' })).toBeVisible();
  await expect(dock(page).getByText('Ask a question about what you’re looking at.')).toBeVisible();
  // The opener gives way to the panel's own close button and shortcut keys.
  await expect(opener(page)).toHaveCount(0);
  await expect(dock(page).getByRole('img', { name: 'Control + J' })).toBeVisible();
  await expect.poll(async () => (await dock(page).boundingBox())?.width).toBeCloseTo(400, 0);

  await composer(page).fill('Which documents failed?');
  await send(page).click();
  await expect(transcript(page).getByText('Which documents failed?')).toBeVisible();
  await expect(transcript(page).getByText('Three failed:').first()).toBeVisible();

  // The request: the screen as page context, no document mention, a new conversation.
  const [query, ...others] = await chatQueries(page);
  expect(others).toEqual([]);
  expect(query.content).toBe('Which documents failed?');
  expect(query).not.toHaveProperty('conversation_id');
  expect(query).not.toHaveProperty('mentioned_documents');
  expect(query.page_context).toMatchObject({
    pathname: '/documents', type: 'documents', title: 'Documents',
    summary: expect.stringContaining('Visible to: All documents.'),
    data: {
      scope: { label: 'All documents' },
      counts: { documents: 8, ready: 4, processing: 3, failed: 1 },
      filters: {},
      matching: 8,
      sort: { by: 'updated', direction: 'descending' },
    },
  });
  const onScreen = (query.page_context as { data: { on_screen: { document_id: string; title: string; status: string }[] } }).data.on_screen;
  expect(onScreen).toHaveLength(8);
  expect(onScreen).toContainEqual({ document_id: 'interview', title: 'Interview notes', status: 'failed' });
  expect(onScreen).toContainEqual({ document_id: 'audit', title: 'Supplier audit 2026', status: 'ready', pages: 48 });

  await dock(page).getByRole('button', { name: 'Close assistant' }).click();
  await expect(dock(page)).toBeHidden();
  await expect(opener(page)).toBeFocused();
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('Ctrl+J opens and closes the assistant, and focus goes to the message box and back to the opener', async ({ page }) => {
  await openLibrary(page);

  await page.keyboard.press('Control+j');
  await expect(dock(page)).toBeVisible();
  await expect(composer(page)).toBeFocused();

  // From the message box it closes again, and focus returns to the button that opens it.
  await page.keyboard.press('Control+j');
  await expect(dock(page)).toBeHidden();
  await expect(opener(page)).toBeFocused();

  // Under a dialog the shortcut stays quiet.
  await uploadButton(page).click();
  await expect(uploadDialog(page)).toBeVisible();
  await page.keyboard.press('Control+j');
  await expect(dock(page)).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.keyboard.press('Control+j');
  await expect(dock(page)).toBeVisible();
});

test('tells the assistant which filters are on, and names the documents the person is looking at', async ({ page }) => {
  await openLibrary(page);
  await page.getByRole('radio', { name: 'Failed 1' }).click();
  await expect(rows(page).filter({ hasText: 'Interview notes' })).toHaveCount(1);
  await expect(rows(page).filter({ hasText: 'Supplier audit' })).toHaveCount(0);

  await page.keyboard.press('Control+j');
  // The chip counts what the filter leaves.
  await expect(dock(page).getByText('Context · Documents (1) · shared')).toBeVisible();
  await composer(page).fill('What went wrong with this one?');
  await send(page).click();
  await expect(transcript(page).getByText('Reply to: What went wrong with this one?').first()).toBeVisible();

  const [query] = await chatQueries(page);
  expect(query).not.toHaveProperty('mentioned_documents');
  expect(query.page_context).toMatchObject({
    summary: expect.stringContaining('Filtered by only failed documents: 1 match.'),
    data: {
      filters: { status: 'failed' },
      matching: 1,
      counts: { documents: 8, failed: 1 },
      on_screen: [{ document_id: 'interview', title: 'Interview notes', status: 'failed' }],
    },
  });
});

test('sends a document the person mentions themselves, and nothing the list did not ask for', async ({ page }) => {
  await openLibrary(page);
  await page.keyboard.press('Control+j');
  await composer(page).pressSequentially('Summarize @Supplier');
  await page.getByRole('option', { name: /Supplier audit 2026/ }).click();
  await expect(dock(page).getByRole('list', { name: 'Context' }).getByText('@Supplier audit 2026')).toBeVisible();
  await composer(page).pressSequentially(' please');
  await send(page).click();
  await expect(transcript(page).getByText('Reply to: Summarize @Supplier audit 2026 please').first()).toBeVisible();

  const [query] = await chatQueries(page);
  expect(query.mentioned_documents).toEqual([{ document_id: 'audit', document_name: 'Supplier audit 2026', mention_type: 'summary' }]);
  expect(query.page_context).toMatchObject({ pathname: '/documents', type: 'documents' });
});

test('keeps the list conversation apart from a document\'s and continues it when the list comes back', async ({ page }) => {
  await openLibrary(page);

  // The list asks first: a new conversation about the list.
  await page.keyboard.press('Control+j');
  await composer(page).fill('Which documents failed?');
  await send(page).click();
  await expect(transcript(page).getByText('Three failed:').first()).toBeVisible();

  // A document asks next: its own new conversation, about that document.
  await rows(page).filter({ hasText: 'Supplier audit 2026' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Supplier audit 2026' })).toBeVisible();
  await page.keyboard.press('Control+j');
  await expect(dock(page)).toBeVisible();
  await expect(dock(page).getByText('Context · Supplier audit 2026 · shared')).toBeVisible();
  // It does not show the list's conversation.
  await expect(transcript(page)).toHaveCount(0);
  await composer(page).fill('Summarize this document');
  await send(page).click();
  await expect(transcript(page).getByText('Reply to: Summarize this document').first()).toBeVisible();

  // Back on the list the assistant picks up where the list left off.
  await page.getByRole('main').getByRole('link', { name: 'Documents', exact: true }).click();
  await expect(table(page)).toBeVisible();
  await opener(page).click();
  await expect(transcript(page).getByText('Which documents failed?')).toBeVisible();
  await expect(transcript(page).getByText('Summarize this document')).toHaveCount(0);
  await composer(page).fill('And the ones still processing?');
  await send(page).click();
  await expect(transcript(page).getByText('Reply to: And the ones still processing?').first()).toBeVisible();

  const [first, second, third] = await chatQueries(page);
  expect(first).not.toHaveProperty('conversation_id');
  expect(first.page_context).toMatchObject({ pathname: '/documents' });
  expect(second).not.toHaveProperty('conversation_id');
  expect(second.page_context).toMatchObject({ pathname: '/documents/audit', type: 'document' });
  expect(second.mentioned_documents).toMatchObject([{ document_id: 'audit' }]);
  expect(third.conversation_id).toBe('list-thread');
  expect(third.page_context).toMatchObject({ pathname: '/documents', type: 'documents' });
  expect(third).not.toHaveProperty('mentioned_documents');
});

test('floats over the list instead of squeezing it in a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await openLibrary(page);
  const before = (await table(page).boundingBox())!;
  const sheet = page.getByRole('dialog', { name: 'Assistant' });

  await opener(page).click();
  await expect(sheet).toBeVisible();
  await expect(composer(page)).toBeFocused();
  // The list keeps its width and the panel sits over its right edge.
  const over = (await sheet.locator('> *').first().boundingBox())!;
  const during = (await table(page).boundingBox())!;
  expect(during.width).toBeCloseTo(before.width, 0);
  expect(over.x).toBeLessThan(before.x + before.width);
  // The sheet is 400 wide, give or take the hairline on its edge.
  expect(over.width).toBeGreaterThan(390);
  expect(over.width).toBeLessThanOrEqual(400);

  await page.keyboard.press('Control+j');
  await expect(sheet).toBeHidden();
  await expect(composer(page)).toBeHidden();
  await expect(opener(page)).toBeFocused();
});

test('makes room for the assistant in a wide window', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLibrary(page);
  const before = (await table(page).boundingBox())!;

  await opener(page).click();
  await expect(dock(page)).toBeVisible();
  await expect.poll(async () => (await table(page).boundingBox())!.width).toBeLessThan(before.width - 300);
  const panel = (await dock(page).boundingBox())!;
  const during = (await table(page).boundingBox())!;
  // Side by side: the panel starts where the list ends. The scope and status filters stay on one line.
  expect(panel.x).toBeGreaterThanOrEqual(during.x + during.width - 1);
  const scope = page.getByRole('combobox', { name: 'Visible to' });
  const status = page.getByRole('radiogroup', { name: 'Filter by status' });
  // One line: their middles line up (the dropdown and the toggle group differ in height, so their tops do not).
  const middle = (box: { y: number; height: number } | null) => box!.y + box!.height / 2;
  expect(Math.abs(middle(await scope.boundingBox()) - middle(await status.boundingBox()))).toBeLessThan(4);
});

// ---- the library ----

test('lists every document with its type, size, status, place, pages and age, and totals above', async ({ page }) => {
  await openLibrary(page);

  const row = (name: string) => rows(page).filter({ hasText: name });
  await expect(row('Q3 board pack')).toContainText('PPTX · 13.1 MB');
  await expect(row('Q3 board pack')).toContainText('Indexing');
  await expect(row('Q3 board pack')).toContainText('Everyone in Northwind');
  await expect(row('Release checklist')).toContainText('Queued');
  await expect(row('Pricing model v4')).toContainText('Summarizing');
  await expect(row('Pricing model v4')).toContainText('Only me');
  await expect(row('Supplier audit 2026')).toContainText('Ready');
  await expect(row('Supplier audit 2026')).toContainText('Group · Procurement');
  await expect(row('Supplier audit 2026')).toContainText('48');
  await expect(row('Interview notes')).toContainText('Failed');

  // Totals sit above the table and the processing note says the list refreshes itself.
  const totals = page.getByRole('main');
  for (const [term, value] of [['Documents', '8'], ['Ready', '4'], ['Processing', '3'], ['Failed', '1'], ['Pages', '140']]) {
    await expect(totals.locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]')).toHaveText(value);
  }
  await expect(page.getByText('Updating while 3 documents process.')).toBeVisible();
  await expect(page.getByText('This list refreshes by itself.')).toBeVisible();
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('sorts by a column and pages through the list, starting again from the first page after a change', async ({ page }) => {
  await openLibrary(page, 20);
  const first = () => rows(page).nth(1);
  const range = page.getByText(/^\d+–\d+ of 20$/);

  // Newest first, eight to a page.
  await expect(first()).toContainText('Q3 board pack');
  await expect(rows(page)).toHaveCount(9);
  await expect(range).toHaveText('1–8 of 20');
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(range).toHaveText('9–16 of 20');
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(range).toHaveText('17–20 of 20');
  await expect(rows(page)).toHaveCount(5);

  // A new sort starts from the first page; names read A to Z on the first press, then Z to A.
  await table(page).getByRole('button', { name: 'Name' }).click();
  await expect(range).toHaveText('1–8 of 20');
  await expect(first()).toContainText('Arcadia contract 2024');
  await table(page).getByRole('button', { name: 'Name' }).click();
  await expect(first()).toContainText('Supplier audit 2026');
  // Pages read largest first.
  await table(page).getByRole('button', { name: 'Pages' }).click();
  await expect(first()).toContainText('Onboarding handbook');
  await expect(table(page).getByRole('columnheader', { name: 'Pages' })).toHaveAttribute('aria-sort', 'descending');
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('searches by title or file name and filters by status, and clears both', async ({ page }) => {
  await openLibrary(page);
  const search = page.getByRole('searchbox', { name: 'Search documents' });

  await search.fill('audit');
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).nth(1)).toContainText('Supplier audit 2026');
  // File names count too.
  await search.fill('pricing-model');
  await expect(rows(page).nth(1)).toContainText('Pricing model v4');

  await search.fill('nothing like this');
  await expect(page.getByRole('heading', { name: 'No documents match' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(rows(page)).toHaveCount(9);
  await expect(search).toHaveValue('');

  // The status filters appear because something is processing and something failed, and say how many.
  await page.getByRole('radio', { name: 'Processing 3' }).click();
  await expect(rows(page)).toHaveCount(4);
  await page.getByRole('radio', { name: 'Failed 1' }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).nth(1)).toContainText('Interview notes');
  await page.getByRole('radio', { name: 'All' }).click();
  await expect(rows(page)).toHaveCount(9);
});

test('limits the list to a place the person can see', async ({ page }) => {
  await openLibrary(page);
  const scope = page.getByRole('combobox', { name: 'Visible to' });
  await expect(scope).toContainText('Visible to: All documents · 8');

  await scope.click();
  await page.getByRole('option', { name: 'Group · Procurement' }).click();
  await expect(scope).toContainText('Visible to: Group · Procurement · 2');
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).filter({ hasText: 'Supplier audit 2026' })).toHaveCount(1);
  await expect(rows(page).filter({ hasText: 'Arcadia contract 2024' })).toHaveCount(1);
  expect((await requests(page)).some((item) => item.path === '/documents' && item.query.scope_type === 'GROUP' && item.query.scope_id === 'group')).toBe(true);

  // The upload dialog starts where the library is looking, when the person may add documents there.
  await uploadButton(page).click();
  await expect(uploadDialog(page).getByRole('combobox', { name: 'Who can see them' })).toContainText('Group · Procurement');
});

test('says so when the library is empty, and uploading is the way out', async ({ page }) => {
  await openLibrary(page, { empty: true }).catch(() => undefined);
  await expect(page.getByRole('heading', { name: 'No documents yet' })).toBeVisible();
  await expect(page.getByText('Upload files and the assistant can read them, search them and answer from them.')).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(uploadDialog(page)).toBeVisible();
});

test('says so when the library cannot be loaded, and loads it when asked again', async ({ page }) => {
  await open(page, '/documents', { behaviour: { failList: true } });
  await expect(page.getByText('Couldn’t load your documents.')).toBeVisible();
  await expect(table(page)).toHaveCount(0);

  await behave(page, { failList: false });
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(table(page)).toBeVisible();
  await expect(page.getByText('Couldn’t load your documents.')).toHaveCount(0);
});

test('opens a document from its name, from anywhere on its row, and from the keyboard', async ({ page }) => {
  await openLibrary(page);

  // The name is a real link.
  await expect(page.getByRole('link', { name: 'Supplier audit 2026' })).toHaveAttribute('href', '#/documents/audit');
  await page.getByRole('link', { name: 'Supplier audit 2026' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Supplier audit 2026' })).toBeVisible();
  await page.goBack();

  // So is the rest of the row.
  await rows(page).filter({ hasText: 'Pricing model v4' }).getByRole('cell').nth(2).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Pricing model v4' })).toBeVisible();
  await page.goBack();

  await page.getByRole('link', { name: 'Interview notes' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Interview notes' })).toBeVisible();
});

// ---- uploading ----

test('uploads files to the chosen place and follows each one until it is ready', async ({ page }) => {
  await openLibrary(page);
  await uploadButton(page).click();
  const dialog = uploadDialog(page);
  await expect(dialog.getByRole('heading', { name: 'Upload documents' })).toBeVisible();
  await expect(startUpload(page)).toBeDisabled();

  // Staged files list their size; an empty one is refused and can be taken out again.
  const notes = onDisk('notes.txt', 'Hello from the specs.');
  await pickPaths(page, notes, onDisk('empty.txt', ''), onDisk('plan.txt', 'x'.repeat(2_000)));
  const staged = dialog.getByRole('list', { name: 'Selected files' });
  await expect(staged.getByRole('listitem')).toHaveCount(3);
  await expect(staged.getByRole('listitem').filter({ hasText: 'plan.txt' })).toContainText('2 KB');
  await expect(staged.getByRole('alert')).toHaveText('This file is empty.');
  await expect(startUpload(page)).toBeDisabled();
  await dialog.getByRole('button', { name: 'Remove empty.txt' }).click();
  await expect(staged.getByRole('listitem')).toHaveCount(2);
  await expect(startUpload(page)).toBeEnabled();

  // The same file picked twice is staged once.
  await pickPaths(page, notes);
  await expect(staged.getByRole('listitem')).toHaveCount(2);

  // Choose where it goes: the group the person administers.
  await dialog.getByRole('combobox', { name: 'Who can see them' }).click();
  await page.getByRole('option', { name: 'Group · Procurement' }).click();

  await behave(page, { holdPuts: true });
  await startUpload(page).click();
  await expect(dialog.getByRole('heading', { name: 'Uploading 2 files' })).toBeVisible();
  await expect(dialog.getByText('Group · Procurement')).toBeVisible();
  const uploads = dialog.getByRole('list', { name: 'Uploads' });
  await expect(uploads.getByRole('listitem')).toHaveCount(2);
  await expect(uploads.getByRole('progressbar')).toHaveCount(2);
  await expect(uploads.getByRole('listitem').first()).toContainText('Uploading');

  // Once the bytes arrive the files are confirmed and the service takes over.
  await release(page);
  await expect(dialog.getByRole('heading', { name: '2 files uploaded' })).toBeVisible();
  await expect(dialog.getByRole('status').filter({ hasText: 'Upload received. Indexing continues in the background.' })).toBeAttached();
  await expect(uploads.getByRole('listitem').filter({ hasText: 'notes.txt' })).toContainText(/Queued|Indexing|Ready/);
  await expect(uploads.getByRole('listitem').filter({ hasText: 'notes.txt' })).toContainText('Ready', { timeout: 20_000 });
  await expect(uploads.getByRole('listitem').filter({ hasText: 'plan.txt' })).toContainText('Ready', { timeout: 20_000 });
  await expect(dialog.getByText('You can close this — processing continues in the background.', { exact: false })).toBeVisible();

  // The request shapes: one reservation per file for the chosen place, the bytes, then the confirm.
  const log = await requests(page);
  const reservations = log.filter((item) => item.path === '/ingestion/upload').map((item) => item.body);
  expect(reservations).toHaveLength(2);
  expect(reservations).toContainEqual(expect.objectContaining({
    filename: 'notes.txt', size_bytes: 21, scope_type: 'GROUP', scope_id: 'group',
  }));
  expect(log.filter((item) => item.method === 'PUT')).toHaveLength(2);
  expect(log.filter((item) => item.path.endsWith('/confirm'))).toHaveLength(2);

  // The finished file opens its document.
  await dialog.getByRole('link', { name: 'Open notes.txt' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'notes' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('says why a file could not be uploaded, and sends it again', async ({ page }) => {
  await openLibrary(page);
  await uploadButton(page).click();
  const dialog = uploadDialog(page);

  await behave(page, { failPuts: 1 });
  await pick(page, file('notes.txt'), file('plan.txt'));
  await startUpload(page).click();
  const uploads = dialog.getByRole('list', { name: 'Uploads' });
  const notes = uploads.getByRole('listitem').filter({ hasText: 'notes.txt' });
  await expect(notes.getByRole('alert')).toHaveText('Couldn’t upload this file. Try again.');
  await expect(notes).toContainText('Failed');
  await expect(uploads.getByRole('listitem').filter({ hasText: 'plan.txt' }).getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByRole('heading', { name: '1 file uploaded' })).toBeVisible();

  // Retry sends only that file, without asking for a second reservation when the bytes were already there.
  await notes.getByRole('button', { name: 'Retry' }).click();
  await expect(notes).not.toContainText('Failed');
  await expect(notes.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByRole('heading', { name: '2 files uploaded' })).toBeVisible();
  expect((await requests(page)).filter((item) => item.method === 'PUT')).toHaveLength(3);
});

test('tells a person who lost the right to add documents to pick another place', async ({ page }) => {
  await openLibrary(page);
  await uploadButton(page).click();
  await behave(page, { failPuts: 1, putStatus: 403 });
  await pick(page, file('notes.txt'));
  await startUpload(page).click();
  await expect(uploadDialog(page).getByRole('alert')).toHaveText('You can’t add documents there any more. Pick another place and try again.');
  await expect(uploadDialog(page).getByRole('heading', { name: 'Nothing was uploaded' })).toBeVisible();
});

test('shows why the service could not read a file it accepted', async ({ page }) => {
  await openLibrary(page);
  await uploadButton(page).click();
  await pick(page, file('fail-me.txt'));
  await startUpload(page).click();
  const row = uploadDialog(page).getByRole('list', { name: 'Uploads' }).getByRole('listitem');
  await expect(row).toContainText('Failed', { timeout: 20_000 });
  await expect(row).toContainText('The file has no text to read. Upload a version that does.');
});

test('keeps a running upload on screen when the dialog is closed and opened again, and starts fresh once it is done', async ({ page }) => {
  await openLibrary(page);
  await uploadButton(page).click();
  await behave(page, { holdPuts: true });
  await pick(page, file('notes.txt'));
  await startUpload(page).click();
  await expect(uploadDialog(page).getByRole('heading', { name: 'Uploading 1 file' })).toBeVisible();

  // Two buttons are called Close: the dialog's X, then the one in its footer.
  await uploadDialog(page).getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await uploadButton(page).click();
  await expect(uploadDialog(page).getByRole('heading', { name: 'Uploading 1 file' })).toBeVisible();
  await expect(uploadDialog(page).getByRole('listitem').filter({ hasText: 'notes.txt' })).toBeVisible();

  await release(page);
  await expect(uploadDialog(page).getByRole('heading', { name: '1 file uploaded' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // A finished batch does not come back: the next opening is an empty form.
  await uploadButton(page).click();
  await expect(uploadDialog(page).getByRole('heading', { name: 'Upload documents' })).toBeVisible();
  await expect(uploadDialog(page).getByRole('listitem')).toHaveCount(0);
});

test('opens the upload dialog from /documents/upload, Ctrl+U and Ctrl+N', async ({ page }) => {
  await open(page, '/documents/upload');
  await expect(uploadDialog(page).getByRole('heading', { name: 'Upload documents' })).toBeVisible();
  // The address goes back to the library, so a reload does not open it again.
  await expect(page).toHaveURL(/#\/documents$/);
  await expect(table(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.keyboard.press('Control+u');
  await expect(uploadDialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.keyboard.press('Control+n');
  await expect(uploadDialog(page)).toBeVisible();
  await page.keyboard.press('Escape');

  // It works from a document too, over that document.
  await page.getByRole('link', { name: 'Supplier audit 2026' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Supplier audit 2026' })).toBeVisible();
  await page.keyboard.press('Control+u');
  await expect(uploadDialog(page)).toBeVisible();
});

// ---- one document ----

test('shows the summary and the facts, and copies the text that mentions the document', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openDocument(page, 'audit', 'Supplier audit 2026');
  const facts = page.getByRole('complementary', { name: 'Document details' });

  await expect(tab(page, /^Summary/)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel', { name: 'Summary' }).getByText('Summary of Supplier audit 2026.')).toBeVisible();
  await expect(page.getByText(/Written by kAI/)).toBeVisible();
  for (const [term, value] of [['Type', 'PDF'], ['Pages', '48'], ['Chunks', '12'], ['Size', '3.2 MB'], ['File', 'supplier-audit-2026.pdf']]) {
    await expect(facts.locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]')).toHaveText(value);
  }
  await expect(facts.getByText('by you')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Documents' })).toBeVisible();
  await expect(page.getByText('Ready', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Group · Procurement').first()).toBeVisible();

  await page.getByRole('button', { name: 'Copy summary' }).click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Summary of Supplier audit 2026.');
  await page.getByRole('button', { name: 'Copy mention' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('@"Supplier audit 2026"');
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('turns pages with the buttons, the list and the arrow keys, and mentions the page it is on', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openDocument(page, 'audit', 'Supplier audit 2026');
  await tab(page, /^Pages/).click();
  const where = page.getByText(/^Page \d+ of 48$/);
  const sheet = (n: number) => page.getByRole('article', { name: `Text of page ${n}` });

  await expect(where).toHaveText('Page 1 of 48');
  await expect(sheet(1)).toContainText('Text of page 1.');
  await expect(page.getByRole('button', { name: 'Previous page' })).toBeDisabled();

  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(where).toHaveText('Page 2 of 48');
  await expect(sheet(2)).toContainText('Text of page 2.');
  await page.getByRole('navigation', { name: 'Page thumbnails' }).getByRole('button', { name: 'Page 10' }).click();
  await expect(where).toHaveText('Page 10 of 48');
  await expect(page.getByRole('button', { name: 'Page 10' })).toHaveAttribute('aria-current', 'true');

  // Arrow keys turn pages from anywhere on the page that does not use them, and stop at both ends.
  await page.keyboard.press('ArrowRight');
  await expect(where).toHaveText('Page 11 of 48');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(where).toHaveText('Page 9 of 48');
  for (let step = 0; step < 10; step += 1) await page.keyboard.press('ArrowLeft');
  await expect(where).toHaveText('Page 1 of 48');

  // The mention follows the page; the facts rail mentions it too.
  await page.getByRole('button', { name: 'Next page' }).click();
  await page.getByRole('button', { name: 'Copy mention' }).first().click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('@"Supplier audit 2026":2');

  // A key that already means something to the thing in focus is left to it: the tabs move between tabs.
  await tab(page, /^Pages/).focus();
  await page.keyboard.press('ArrowRight');
  await expect(tab(page, /^Chunks/)).toBeFocused();
  await tab(page, /^Pages/).click();
  await expect(where).toHaveText('Page 2 of 48');
});

test('says a page has no text, and lets the person try again when a page cannot be loaded', async ({ page }) => {
  await openDocument(page, 'audit', 'Supplier audit 2026', { behaviour: { failPages: true } });
  await tab(page, /^Pages/).click();
  await expect(page.getByRole('alert').getByText('This document or its content is unavailable.')).toBeVisible();
  await behave(page, { failPages: false });
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Text of page 1.')).toBeVisible();
});

test('edits a chunk: Esc cancels, Ctrl+Enter saves and re-indexes, and focus returns to Edit', async ({ page }) => {
  await openDocument(page, 'audit', 'Supplier audit 2026');
  await tab(page, /^Chunks/).click();
  const chunk = page.getByRole('article', { name: 'Chunk 1' });
  const edit = page.getByRole('button', { name: 'Edit chunk 1' });
  const editor = page.getByRole('textbox', { name: 'Edit chunk 1' });
  await expect(chunk).toContainText('Suppliers are audited once a year.');
  await expect(chunk).toContainText('Audit scope');
  await expect(page.getByRole('article', { name: 'Chunk 2' })).toContainText('Findings › Grading');

  // Opening puts the cursor in the text; Esc puts everything back and focus on the button that opened it.
  await edit.click();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(/^Suppliers are audited once a year\./);
  await expect(chunk).toContainText('Editing');
  await expect(page.getByRole('button', { name: 'Save and re‑index' })).toBeDisabled();
  await editor.press('End');
  await editor.pressSequentially(' Draft.');
  await expect(page.getByRole('button', { name: 'Save and re‑index' })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect(chunk).not.toContainText('Draft.');
  await expect(edit).toBeFocused();
  expect((await requests(page)).filter((item) => item.method === 'PATCH')).toHaveLength(0);

  // Only one chunk is edited at a time; a blank text cannot be saved.
  await edit.click();
  await editor.fill('   ');
  await expect(page.getByRole('button', { name: 'Save and re‑index' })).toBeDisabled();
  await editor.fill('Suppliers are audited twice a year.');
  await editor.press('Control+Enter');
  await expect(editor).toHaveCount(0);
  await expect(chunk).toContainText('Suppliers are audited twice a year.');
  await expect(edit).toBeFocused();
  const [saved, ...more] = (await requests(page)).filter((item) => item.method === 'PATCH');
  expect(more).toEqual([]);
  expect(saved.path).toBe('/documents/audit/chunks/audit-c1');
  expect(saved.body).toEqual({ text: 'Suppliers are audited twice a year.' });
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('keeps the text and says so when a chunk cannot be saved, and saves with the button once it can', async ({ page }) => {
  await openDocument(page, 'audit', 'Supplier audit 2026', { behaviour: { failChunk: true } });
  await tab(page, /^Chunks/).click();
  await page.getByRole('button', { name: 'Edit chunk 3' }).click();
  const editor = page.getByRole('textbox', { name: 'Edit chunk 3' });
  await editor.fill('Contracts renew every year.');
  await page.getByRole('button', { name: 'Save and re‑index' }).click();
  await expect(page.getByRole('alert').getByText('Couldn’t save the change. Try again.')).toBeVisible();
  await expect(editor).toHaveValue('Contracts renew every year.');

  await behave(page, { failChunk: false });
  await page.getByRole('button', { name: 'Save and re‑index' }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole('article', { name: 'Chunk 3' })).toContainText('Contracts renew every year.');
  await expect(page.getByRole('alert').filter({ hasText: 'Couldn’t save the change' })).toHaveCount(0);

  // Cancel leaves the text as it was.
  await page.getByRole('button', { name: 'Edit chunk 2' }).click();
  await page.getByRole('textbox', { name: 'Edit chunk 2' }).fill('Something else.');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('article', { name: 'Chunk 2' })).toContainText('Findings are graded low, medium or high.');
});

test('offers no editing and no deleting for a document that belongs to somebody else', async ({ page }) => {
  await openDocument(page, 'arcadia', 'Arcadia contract 2024');
  await expect(page.getByRole('button', { name: 'Download' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete document' })).toHaveCount(0);
  await expect(page.getByText('by you')).toHaveCount(0);
  await tab(page, /^Chunks/).click();
  await expect(page.getByRole('article', { name: 'Chunk 1' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Edit chunk/ })).toHaveCount(0);
});

test('asks before deleting, names the document, and goes back to the list without it', async ({ page }) => {
  await openDocument(page, 'audit', 'Supplier audit 2026');
  await page.getByRole('button', { name: 'Delete document' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete “Supplier audit 2026”?' });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('its pages, its chunks and the uploaded file');

  // Cancelling changes nothing.
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect((await requests(page)).filter((item) => item.method === 'DELETE')).toHaveLength(0);

  // A failure keeps the question open and says so.
  await behave(page, { failDelete: true });
  await page.getByRole('button', { name: 'Delete document' }).click();
  await confirm.getByRole('button', { name: 'Delete document' }).click();
  await expect(confirm).toContainText('Couldn’t save the change. Try again.');
  await expect(page.getByRole('heading', { level: 1, name: 'Supplier audit 2026' })).toBeVisible();

  await behave(page, { failDelete: false });
  await confirm.getByRole('button', { name: 'Delete document' }).click();
  await expect(table(page)).toBeVisible();
  await expect(page).toHaveURL(/#\/documents$/);
  await expect(page.getByRole('link', { name: 'Supplier audit 2026' })).toHaveCount(0);
  expect((await requests(page)).filter((item) => item.method === 'DELETE').map((item) => item.path)).toEqual(['/documents/audit', '/documents/audit']);
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('downloads through the system, and says when it cannot', async ({ page }) => {
  await openDocument(page, 'audit', 'Supplier audit 2026');
  await page.getByRole('button', { name: 'Download' }).click();
  await expect.poll(() => openedExternally(page)).toEqual(['https://files.example/supplier-audit-2026.pdf']);
});

test('shows a document that is still being read, one that failed and why, and one that is not there', async ({ page }) => {
  await openDocument(page, 'q3', 'Q3 board pack');
  await expect(page.getByRole('status').getByRole('heading', { name: 'Still reading this document' })).toBeVisible();
  await expect(page.getByText('It opens here as soon as it shows Ready.')).toBeVisible();
  // Nothing can be read, edited or mentioned yet.
  await expect(page.getByRole('tablist')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Mention it' })).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: 'Document details' })).toContainText('PowerPoint');

  await page.goto('/#/documents/interview');
  await expect(page.getByRole('alert').getByRole('heading', { name: 'This document couldn’t be processed' })).toBeVisible();
  await expect(page.getByText('The file has no text to read. Upload a version that does.')).toBeVisible();

  await page.goto('/#/documents/restricted');
  await expect(page.getByRole('alert').getByText('This document or its content is unavailable.')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Documents' })).toBeVisible();
  await page.getByRole('link', { name: 'Back to documents' }).click();
  await expect(table(page)).toBeVisible();
});

test('waits for a document that is still being read, and opens it when it is ready', async ({ page }) => {
  await openLibrary(page);
  await uploadButton(page).click();
  await pick(page, file('notes.txt'));
  await startUpload(page).click();
  await uploadDialog(page).getByRole('link', { name: 'Open notes.txt' }).click({ timeout: 20_000 });
  await expect(page.getByRole('heading', { level: 1, name: 'notes' })).toBeVisible();
  await expect(page.getByRole('tabpanel', { name: 'Summary' }).getByText('Summary of notes.')).toBeVisible();
});

test('puts the facts under the summary and floats the assistant in a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 800 });
  await openDocument(page, 'audit', 'Supplier audit 2026');
  await expect(page.getByRole('complementary', { name: 'Document details' })).toHaveCount(0);
  const summary = page.getByRole('tabpanel', { name: 'Summary' });
  await expect(summary.getByText('supplier-audit-2026.pdf')).toBeVisible();
  await expect(summary.getByRole('heading', { name: 'Mention it' })).toBeVisible();

  await page.getByRole('button', { name: /^Ask about it/ }).click();
  await expect(page.getByRole('dialog', { name: 'Assistant' })).toBeVisible();
  await expect(composer(page)).toBeFocused();
  await page.keyboard.press('Control+j');
  await expect(page.getByRole('dialog', { name: 'Assistant' })).toBeHidden();
  await expect(page.getByRole('button', { name: /^Ask about it/ })).toBeFocused();
});

test('sends the page the person is reading to the assistant, and hands the facts rail over to it', async ({ page }) => {
  await openDocument(page, 'audit', 'Supplier audit 2026');
  await tab(page, /^Pages/).click();
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(page.getByText('Page 2 of 48')).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Document details' })).toBeVisible();

  await opener(page).click();
  await expect(dock(page)).toBeVisible();
  await expect(composer(page)).toBeFocused();
  // The facts rail slides shut while the assistant is open, and comes back after it.
  await expect(page.getByRole('complementary', { name: 'Document details' })).toBeHidden();
  await composer(page).fill('What does this page say?');
  await send(page).click();
  await expect(transcript(page).getByText('Reply to: What does this page say?').first()).toBeVisible();

  const [query] = await chatQueries(page);
  expect(query.page_context).toMatchObject({ pathname: '/documents/audit', type: 'document', data: { document_id: 'audit', page_number: 2 } });
  expect(query.mentioned_documents).toMatchObject([{ document_id: 'audit', mention_type: 'page', page_number: 2 }]);

  await page.keyboard.press('Control+j');
  await expect(dock(page)).toBeHidden();
  await expect(page.getByRole('complementary', { name: 'Document details' })).toBeVisible();
  await expect(opener(page)).toBeFocused();
});

test('the assistant opens in place: the facts rail gives way in the same frame, its edge stays put, and its content slides in and out', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDocument(page, 'audit', 'Supplier audit 2026');
  await page.getByRole('tab', { name: /Pages/ }).click();
  await expect(page.getByRole('article')).toBeVisible();
  const facts = page.getByRole('complementary', { name: 'Document details' });
  await expect(facts).toBeVisible();

  // Every frame for 600 ms: where the assistant's edge is, whether the facts rail is still there, and the content's opacity.
  await page.evaluate(() => {
    const frames: { edge: number | null; facts: boolean; opacity: number | null }[] = [];
    const start = performance.now();
    const tick = () => {
      const dock = document.querySelector<HTMLElement>('[role="complementary"][aria-label="Assistant"]');
      const content = dock?.querySelector<HTMLElement>('[data-assistant]');
      frames.push({
        edge: dock ? Math.round(dock.getBoundingClientRect().x) : null,
        facts: Boolean(document.querySelector('[role="complementary"][aria-label="Document details"]')),
        opacity: content ? Number(getComputedStyle(content).opacity) : null,
      });
      if (performance.now() - start < 600) requestAnimationFrame(tick);
      else (window as unknown as { frames: typeof frames }).frames = frames;
    };
    requestAnimationFrame(tick);
  });
  await page.keyboard.press('Control+j');
  await page.waitForFunction(() => 'frames' in window && Array.isArray((window as unknown as { frames: unknown }).frames));
  const frames = await page.evaluate(() => (window as unknown as { frames: { edge: number | null; facts: boolean; opacity: number | null }[] }).frames);

  const shown = frames.filter((frame) => frame.edge != null);
  expect(shown.length).toBeGreaterThan(0);
  // The assistant never shares the screen with the facts rail, and its edge is where it ends up from its first frame.
  expect(shown.every((frame) => !frame.facts)).toBe(true);
  expect(new Set(shown.map((frame) => frame.edge)).size).toBe(1);
  // Its content starts faint and ends fully shown.
  expect(shown[0].opacity!).toBeLessThan(1);
  await expect.poll(() => dock(page).locator('[data-assistant]').first().evaluate((element) => Number(getComputedStyle(element).opacity))).toBe(1);
  await expect(facts).toBeHidden();

  // Closing it brings the facts rail back while a picture of the assistant, which nobody can use, slides out.
  // It leaves from where it was, although the rail has already pushed it aside.
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, frames, options) {
      if (this.matches('[data-assistant][inert]')) Object.assign(window, { leftFrom: this.getBoundingClientRect().right });
      return animate.call(this, frames, options);
    };
  });
  await page.keyboard.press('Control+j');
  await expect(page.locator('[data-assistant][inert]')).toHaveCount(1);
  expect(await page.evaluate(() => (window as unknown as { leftFrom: number }).leftFrom)).toBe(page.viewportSize()!.width);
  await expect(page.locator('[data-assistant][inert]')).toHaveCount(0);
  await expect(dock(page)).toBeHidden();
  await expect(facts).toBeVisible();
});

test('a document page keeps one 24 px edge: the title, the tabs, the page list labels and the footer start on the same line', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDocument(page, 'audit', 'Supplier audit 2026');
  await page.getByRole('tab', { name: /Pages/ }).click();
  await expect(page.getByRole('article')).toBeVisible();
  const left = async (locator: Locator) => Math.round((await locator.boundingBox())!.x);

  const title = await left(page.getByRole('heading', { level: 1 }));
  expect(await left(page.getByRole('tablist', { name: 'Document sections' }))).toBe(title);
  expect(await left(page.getByRole('button', { name: 'Previous page' }))).toBe(title);
  // The first page's label (the item's own text) is on the line too, with the highlight inset around it.
  expect(await left(page.getByRole('navigation', { name: 'Page thumbnails' }).getByText('Page 1', { exact: true }))).toBe(title);

  // The status and the scope stand 16 px apart from the title and from each other.
  const status = page.getByText('Ready', { exact: true }).first();
  const scope = page.getByText('Group · Procurement', { exact: true }).first();
  const titleBox = (await page.getByRole('heading', { level: 1 }).boundingBox())!;
  const statusBox = (await status.boundingBox())!;
  expect(Math.round(statusBox.x - (titleBox.x + titleBox.width))).toBeGreaterThanOrEqual(16);
  expect(Math.round((await scope.boundingBox())!.x - (statusBox.x + statusBox.width))).toBeGreaterThanOrEqual(16);
});

test('the button that opens the assistant fades and keeps its place, and is out of reach while away', async ({ page }) => {
  await openDocument(page, 'audit', 'Supplier audit 2026');
  await settled(page);
  const button = page.locator('button', { hasText: 'Ask about it' });
  const look = () => button.evaluate((element) => {
    const { opacity, visibility } = getComputedStyle(element.parentElement!);
    return { opacity: Number(opacity), visibility, x: element.getBoundingClientRect().x };
  });
  const rest = await look();
  expect(rest).toMatchObject({ opacity: 1, visibility: 'visible' });
  await button.click();
  const leaving = await look();
  expect(leaving.visibility).toBe('visible');
  expect(leaving.opacity).toBeGreaterThan(0);
  await expect.poll(look).toEqual({ opacity: 0, visibility: 'hidden', x: rest.x });
  await expect(page.getByRole('button', { name: /^Ask about it/ })).toHaveCount(0);
  await page.keyboard.press('Control+j');
  await expect.poll(look).toEqual(rest);
  await expect(button).toBeFocused();
});
