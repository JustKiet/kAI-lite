import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { installFixture } from './chat-fixture';
import { settled } from './motion';

/**
 * The sidebar unmounts a dialog 160 ms after it starts closing, and that timer also clears whatever
 * dialog was opened in the meantime. Wait it out before the next menu action.
 */
async function dialogClosed(page: Page) {
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

/**
 * The message box is an Astryx composer input: a combobox, because "@" opens a list of documents (it is a plain textbox
 * only while that list is off, for example during a reply). Name it by what the person reads.
 */
const messageBox = (page: Page, name: string | RegExp = 'Message kAI') => page.getByRole('combobox', { name });

/** Astryx names the composer's send button "Send" (and "Stop" while a reply runs). */
const send = (page: Page) => page.getByRole('button', { name: 'Send', exact: true });

/**
 * Astryx's ClickableCard keeps a visually hidden button under the card's content, so a person (and this click) lands
 * on the content, and the card passes the click on. A plain click would wait for the hidden button to be uncovered.
 */
const pressCard = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' }).click({ force: true });

/** The reply text of each of the agent's turns, without the name and avatar the article also holds. */
const replies = (page: Page, agent = 'kAI') => page.getByRole('article', { name: agent }).getByText(/^Fixture reply to/);

/** A row's actions button appears when the row is pointed at or focused (Astryx's reveal), so point at the row first. */
async function openActions(page: Page, name: string) {
  await page.getByRole('navigation', { name: 'Primary' }).getByText(name, { exact: true }).first().hover();
  await page.getByRole('button', { name: `Actions for ${name}` }).click();
}

/**
 * Signs in on a fresh page. `switches` are fixture switches that stay on for the whole test: `hold` keeps each reply open
 * until `release`, `markdown` and `citations` change what the reply contains.
 */
async function start(page: Page, switches: Record<string, string> = {}) {
  await installFixture(page);
  await page.addInitScript((entries) => {
    for (const [key, value] of Object.entries(entries)) sessionStorage.setItem(`fixture.${key}`, value);
  }, switches);
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in with your browser' }).click();
  await messageBox(page).waitFor();
}

/** Lets the reply that is being held finish. Replies after it are held again only when `holdNext` is set. */
const release = (page: Page, holdNext = false) => page.evaluate((hold) => {
  if (!hold) sessionStorage.removeItem('fixture.hold');
  (window as unknown as { __release: () => void }).__release();
}, holdNext);

/** What the fixture server has received so far. */
const sent = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem('fixture.prompts') ?? '[]') as string[]);

test('streams a new chat and a continuation, restores history, and handles workspace access changes', async ({ page }) => {
  await installFixture(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in with your browser' }).click();
  await expect(page.getByRole('heading', { name: /^Good (morning|afternoon|evening), Linh\.$/ })).toBeVisible();
  await messageBox(page).fill('Hello kAI');
  await send(page).click();
  await expect(page).toHaveURL(/#\/chat\/test-thread$/);
  await expect(page.getByText('Fixture reply to Hello kAI', { exact: true })).toHaveCount(1);

  await page.reload();
  await expect(page.getByRole('article', { name: 'Message from user' })).toContainText('Hello kAI');
  await expect(replies(page)).toHaveText('Fixture reply to Hello kAI');
  await messageBox(page).fill('Follow up');
  await send(page).click();
  await expect(replies(page)).toHaveText([
    'Fixture reply to Hello kAI',
    'Fixture reply to Follow up',
  ]);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in with your browser' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in with your browser' }).click();
  await messageBox(page).waitFor();
  await page.evaluate(() => sessionStorage.setItem('fixture.removed', 'on'));
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveText('Your workspace access was removed.');
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`asks before leaving a chat that is replying, and the reply keeps running in ${colorScheme} mode`, async ({ page }) => {
    await installFixture(page);
    await page.addInitScript(() => sessionStorage.setItem('fixture.hold', 'on'));
    await page.emulateMedia({ colorScheme });
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in with your browser' }).click();
    await messageBox(page).fill('Hold the line');
    await send(page).click();
    await expect(page).toHaveURL(/#\/chat\/test-thread$/);
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();

    const leave = page.getByRole('alertdialog', { name: 'Leave while it’s replying?' });
    const stay = async () => {
      await leave.getByRole('button', { name: 'Stay' }).click();
      await expect(leave).toHaveCount(0);
      await expect(page).toHaveURL(/#\/chat\/test-thread$/);
    };
    // A link in the sidebar, the New chat button, the palette and the keyboard shortcut all ask first.
    await page.getByRole('link', { name: 'Agents' }).click();
    await expect(leave).toBeVisible();
    await expect(leave).toContainText('The reply keeps running. You’ll see Replying next to this chat until it ends.');
    await stay();
    await page.getByRole('button', { name: /^New chat/ }).click();
    await expect(leave).toBeVisible();
    await stay();
    await page.keyboard.press('ControlOrMeta+n');
    await expect(leave).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(leave).toHaveCount(0);
    await expect(page).toHaveURL(/#\/chat\/test-thread$/);
    await page.keyboard.press('ControlOrMeta+k');
    await page.getByRole('option', { name: /Go to Agents/ }).click();
    await expect(leave).toBeVisible();
    await stay();

    await page.getByRole('link', { name: 'Agents' }).click();
    await leave.getByRole('button', { name: 'Leave' }).click();
    await expect(page).toHaveURL(/#\/agents/);
    // The reply goes on without the screen: the chat is marked as replying until it ends.
    const marker = page.getByRole('link', { name: /Hold the line/ }).getByRole('img', { name: 'Replying' });
    await expect(marker).toBeVisible();
    await page.evaluate(() => (window as unknown as { __release: () => void }).__release());
    await expect(marker).toHaveCount(0);
    await page.getByRole('link', { name: /Hold the line/ }).click();
    await expect(replies(page)).toHaveText('Fixture reply to Hold the line');
  });

  test(`runs a project chat with an agent, an indexed attachment, and a document source in ${colorScheme} mode`, async ({ page }) => {
    await installFixture(page, true);
    await page.emulateMedia({ colorScheme });
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in with your browser' }).click();
    await page.getByRole('button', { name: 'New project', exact: true }).click();
    await page.getByRole('textbox', { name: 'Name' }).fill('Vendor reviews');
    await page.getByRole('button', { name: 'Create', exact: true }).click();
    await openActions(page, 'Vendor reviews');
    await page.getByRole('menuitem', { name: 'New chat in project' }).click();
    await expect(page.getByRole('combobox', { name: 'Project: Vendor reviews' })).toBeVisible();

    await page.getByRole('combobox', { name: /Agent for this chat/ }).click();
    await expect(page.getByText('Reasoning model · high')).toBeVisible();
    await page.getByRole('option', { name: /Research assistant/ }).click();
    await page.getByRole('button', { name: 'Mention a document' }).click();
    await messageBox(page, /^Message/).fill('@Audit');
    await page.getByRole('option', { name: /Audit 2026/ }).click();
    await page.locator('input[type=file]').setInputFiles({ name: 'proof.txt', mimeType: 'text/plain', buffer: Buffer.from('proof') });
    await messageBox(page, 'Message Research assistant').fill('Review the documents');
    await send(page).click();
    await expect(page.getByRole('status').filter({ hasText: 'Preparing attachments' })).toBeVisible();
    await expect(page.getByText('Fixture reply to Review the documents')).toBeVisible();
    await pressCard(page, 'Source 1: Audit 2026');
    const panel = page.getByRole('complementary', { name: 'Sources' });
    await expect(panel.getByText('Audit source passage')).toBeVisible();
    await page.getByRole('button', { name: 'Open Audit 2026' }).click();
    await expect(page.getByText('Full audit preview')).toBeVisible();
    await page.getByRole('button', { name: 'Back to sources' }).click();
    await expect(panel.getByText('Audit source passage')).toBeVisible();
    await page.getByRole('button', { name: 'Close panel' }).click();
    await pressCard(page, 'summary.txt');
    await expect(page.getByText('Generated preview text')).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem('fixture.retriedArtifact'))).toBe('on');
    await pressCard(page, 'chart.png');
    const image = page.getByRole('img', { name: 'File preview' });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(1);
    await pressCard(page, 'evidence.zip');
    // Astryx also announces an empty state in its live region, so look inside the panel that shows it.
    await expect(page.getByRole('complementary', { name: 'Artifact: evidence.zip' })
      .getByText('Preview is unavailable for this file type.', { exact: false })).toBeVisible();

    await openActions(page, 'Vendor reviews');
    await page.getByRole('menuitem', { name: 'Rename project' }).click();
    await page.getByRole('textbox', { name: 'Name' }).fill('Supplier reviews');
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await dialogClosed(page);
    await openActions(page, 'Review the documents');
    await page.getByRole('menuitem', { name: 'Rename conversation' }).click();
    await page.getByRole('textbox', { name: 'Title' }).fill('Reviewed');
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    await dialogClosed(page);
    await openActions(page, 'Reviewed');
    await page.getByRole('menuitem', { name: 'Move to project' }).click();
    // The radio is a hidden input behind a drawn box, so click the visible label like a person would.
    await page.getByRole('dialog').getByText('No project', { exact: true }).click();
    await expect(page.getByRole('radio', { name: 'No project' })).toBeChecked();
    await page.getByRole('button', { name: 'Move', exact: true }).click();
    await dialogClosed(page);

    await openActions(page, 'Supplier reviews');
    await page.getByRole('menuitem', { name: 'Delete project' }).click();
    await page.getByRole('button', { name: 'Delete project', exact: true }).click();
    await dialogClosed(page);
    await expect(page.getByRole('button', { name: 'Actions for Supplier reviews' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Reviewed' })).toBeVisible();
    await openActions(page, 'Reviewed');
    await page.getByRole('menuitem', { name: 'Delete conversation' }).click();
    await page.getByRole('button', { name: 'Delete conversation', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Reviewed' })).toHaveCount(0);
  });
}

test('keeps a draft written during a reply, queues it with Enter, and sends it when the reply ends', async ({ page }) => {
  await start(page, { hold: 'on' });
  await messageBox(page).fill('First question');
  await send(page).click();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();

  // The document list is off during a reply, so the box is a plain textbox, and Enter queues instead of sending.
  const draft = page.getByRole('textbox', { name: 'Message kAI' });
  await draft.fill('Second question');
  await expect(page.getByText('Draft kept · sends when the reply ends')).toBeVisible();
  await draft.press('Enter');
  await expect(page.getByText('Queued · sends when the reply ends')).toBeVisible();
  await expect(draft).toHaveText('Second question');
  expect(await sent(page)).toEqual(['First question']);

  await release(page);
  await expect(replies(page)).toHaveText(['Fixture reply to First question', 'Fixture reply to Second question']);
  expect(await sent(page)).toEqual(['First question', 'Second question']);
});

test('stops a reply with the button or Escape, keeps the draft, and shows the reply as incomplete', async ({ page }) => {
  await start(page, { hold: 'on' });
  await messageBox(page).fill('Long answer');
  await send(page).click();
  await page.getByRole('textbox', { name: 'Message kAI' }).fill('Kept draft');
  await page.getByRole('textbox', { name: 'Message kAI' }).press('Enter');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByText('Stopped by you · incomplete')).toBeVisible();
  // A stopped reply does not send what was queued behind it: the words wait in the box for the person.
  await expect(messageBox(page)).toHaveText('Kept draft');
  expect(await sent(page)).toEqual(['Long answer']);

  await send(page).click();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Message kAI' }).press('Escape');
  await expect(page.getByText('Stopped by you · incomplete')).toHaveCount(2);
  expect(await sent(page)).toEqual(['Long answer', 'Kept draft']);
});

test('refuses empty and surplus files, and lets a staged file be removed', async ({ page }) => {
  await start(page);
  const files = page.locator('input[type=file]');
  const attachments = (count: number) => page.getByRole('list', { name: `Context · ${count}` }).getByRole('listitem');
  await files.setInputFiles({ name: 'empty.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) });
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toContainText('Choose a non-empty file up to 100 MB');

  await files.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  await expect(attachments(1)).toHaveText('notes.txt');
  await page.getByRole('button', { name: /^Remove/ }).click();
  await expect(page.getByRole('list', { name: /^Context/ })).toHaveCount(0);

  await files.setInputFiles(Array.from({ length: 21 }, (_, index) => ({
    name: `file-${index}.txt`, mimeType: 'text/plain', buffer: Buffer.from(`file ${index}`),
  })));
  await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toContainText('You can add up to 20 files and mentions per message.');
  await expect(attachments(20)).toHaveCount(20);
});

test('starts from the keyboard: suggestions, the document list, and an Enter that waits for the input method', async ({ page }) => {
  await start(page);
  const box = messageBox(page);
  await box.click();
  // The first card is marked from the start; the arrow keys move the mark and Enter runs the marked suggestion.
  await box.press('ArrowDown');
  await box.press('Enter');
  await expect(box).toHaveText('Plan my week');

  // Enter while an input method is composing (Vietnamese Telex, for example) belongs to the input method, not to Send.
  await box.evaluate((element) => {
    element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true, cancelable: true }));
  });
  await expect(box).toHaveText('Plan my week');
  await box.evaluate((element) => element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
  await box.press('Enter');
  await expect(page).toHaveURL(/#\/chat\/test-thread$/);
  await expect(replies(page)).toHaveText('Fixture reply to Plan my week');
  expect(await sent(page)).toEqual(['Plan my week']);

  // "@" opens the documents: first how to use them, then what the search found, and Escape closes the list.
  await box.pressSequentially('@');
  await expect(page.getByText('Documents · type to search').first()).toBeVisible();
  await box.pressSequentially('zzz');
  await expect(page.getByText('No matching documents.').first()).toBeVisible();
  await box.press('Escape');
  await expect(page.getByText('No matching documents.')).toHaveCount(0);
});

test('draws assistant Markdown safely: unsafe links stay text, images are not fetched, links open outside the app', async ({ page }) => {
  await start(page, { markdown: 'on', citations: 'on' });
  await messageBox(page).fill('Show findings');
  await send(page).click();
  const reply = page.getByRole('article', { name: 'kAI' });
  await expect(reply.getByRole('heading', { name: 'Findings for Show findings' })).toBeVisible();
  await expect(reply.getByRole('listitem').filter({ hasText: 'Second point with inline code' })).toBeVisible();
  await expect(reply.getByRole('table')).toContainText('Pass');
  await expect(reply.getByText('const answer: number = 42;')).toBeVisible();
  await expect(page.locator('img[src*="pixel.png"]')).toHaveCount(0);
  for (const text of ['write to us', 'run this']) {
    await expect(reply.getByText(text)).toBeVisible();
    await expect(reply.getByRole('link', { name: text })).toHaveCount(0);
  }
  const guide = reply.getByRole('link', { name: /^guide/ });
  await expect(guide).toHaveAttribute('href', 'https://example.com/guide');
  await guide.click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('fixture.opened'))).toBe('["https://example.com/guide"]');
  await expect(page).toHaveURL(/#\/chat\/test-thread$/);

  // The marker [1] is the first source. From the keyboard it opens the panel on that source, Escape closes the panel,
  // and the focus goes back to the marker.
  const marker = reply.getByRole('button', { name: 'Source 1', exact: true });
  await marker.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('complementary', { name: 'Sources', exact: true });
  await expect(panel).toBeVisible();
  await expect(panel.getByText('Audit source passage')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Close panel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(marker).toBeFocused();
});

test('places the sources panel by the room there is: in the window aside, beside the chat, or over it', async ({ page }) => {
  await start(page, { citations: 'on' });
  await messageBox(page).fill('Where does this go');
  await send(page).click();
  await expect(replies(page)).toHaveText('Fixture reply to Where does this go');
  const heading = page.getByRole('heading', { level: 1 });
  const panel = page.getByRole('complementary', { name: 'Sources', exact: true });
  const top = async (locator: typeof panel) => (await locator.boundingBox())!.y;

  for (const [width, height, placement] of [[1440, 900, 'docked'], [1280, 720, 'beside'], [900, 700, 'over']] as const) {
    await page.setViewportSize({ width, height });
    await pressCard(page, 'Source 1: Audit 2026');
    await expect(panel).toBeVisible();
    if (placement === 'docked') {
      // In the window's aside the panel runs the full height, level with the page title.
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(await top(panel)).toBeLessThan(await top(heading));
    } else if (placement === 'beside') {
      // Beside the chat the panel sits under the page header.
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(await top(panel)).toBeGreaterThan(await top(heading));
    } else {
      await expect(page.getByRole('dialog', { name: 'Sources' }).getByRole('complementary', { name: 'Sources', exact: true })).toBeVisible();
    }
    await page.getByRole('button', { name: 'Close panel' }).click();
    await expect(panel).toHaveCount(0);
  }
});

test('copies a reply and says so', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await start(page);
  await messageBox(page).fill('Copy me');
  await send(page).click();
  await expect(replies(page)).toHaveText('Fixture reply to Copy me');
  await page.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Fixture reply to Copy me');
});

test('shows why a message was not delivered or a history did not load, and recovers', async ({ page }) => {
  await start(page);
  await page.evaluate(() => sessionStorage.setItem('fixture.failQuery', 'on'));
  await messageBox(page).fill('This will fail');
  await send(page).click();
  await expect(page.getByText('Delivery couldn’t be confirmed. Check your conversation history before sending again.')).toBeVisible();
  // What was typed comes back to the box, so nothing is lost.
  await expect(messageBox(page)).toHaveText('This will fail');
  await page.evaluate(() => sessionStorage.removeItem('fixture.failQuery'));
  await send(page).click();
  await expect(page).toHaveURL(/#\/chat\/test-thread$/);
  await expect(replies(page)).toHaveText('Fixture reply to This will fail');

  await page.evaluate(() => sessionStorage.setItem('fixture.failMessages', 'on'));
  await page.reload();
  await expect(page.getByText('Couldn’t load this conversation.')).toBeVisible();
  await page.evaluate(() => sessionStorage.removeItem('fixture.failMessages'));
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(replies(page)).toHaveText('Fixture reply to This will fail');
});

test('retries a reply and edits a message, asking first because later messages are deleted', async ({ page }) => {
  await start(page);
  for (const prompt of ['First', 'Second']) {
    await messageBox(page).fill(prompt);
    await send(page).click();
    await expect(page.getByText(`Fixture reply to ${prompt}`, { exact: true })).toBeVisible();
  }

  // Retrying the first reply deletes the second exchange, so it asks first; Stay keeps everything.
  await page.getByRole('button', { name: 'Retry', exact: true }).first().click();
  const retry = page.getByRole('alertdialog', { name: 'Retry this reply?' });
  await expect(retry).toContainText('The 2 messages after this one will be deleted.');
  await retry.getByRole('button', { name: 'Cancel' }).click();
  await expect(retry).toHaveCount(0);
  await expect(replies(page)).toHaveCount(2);
  await page.getByRole('button', { name: 'Retry', exact: true }).first().click();
  await retry.getByRole('button', { name: 'Delete 2 and retry' }).click();
  await expect(replies(page)).toHaveText('Fixture reply to First');
  await expect(page.getByText('Second', { exact: true })).toHaveCount(0);
  expect(await sent(page)).toEqual(['First']);

  // Editing the message deletes its own reply, so it asks again, then sends the new words.
  await page.getByRole('button', { name: 'Edit message' }).click();
  await page.getByRole('textbox', { name: 'Edit message' }).fill('First, edited');
  await page.getByRole('button', { name: 'Save and resend', exact: true }).click();
  const edit = page.getByRole('alertdialog', { name: 'Edit and resend?' });
  await expect(edit).toContainText('The 1 message after this one will be deleted.');
  await edit.getByRole('button', { name: 'Delete 1 and resend' }).click();
  await expect(replies(page)).toHaveText('Fixture reply to First, edited');
  await expect(page.getByRole('article', { name: 'Message from user' })).toContainText('First, edited');
  expect(await sent(page)).toEqual(['First, edited']);
});

test('keeps the draft and marks the file when it cannot be prepared, and sends once it can', async ({ page }) => {
  await start(page);
  await page.evaluate(() => sessionStorage.setItem('fixture.failUpload', 'on'));
  await page.locator('input[type=file]').setInputFiles({ name: 'proof.txt', mimeType: 'text/plain', buffer: Buffer.from('proof') });
  await messageBox(page).fill('Check the proof');
  await send(page).click();
  await expect(page.getByText('A file couldn’t be prepared. Retry or remove it before sending.')).toBeVisible();
  await expect(page.getByRole('list', { name: /^Context/ }).getByRole('listitem')).toContainText('failed');
  await expect(messageBox(page)).toHaveText('Check the proof');
  expect(await sent(page)).toEqual([]);

  await page.evaluate(() => sessionStorage.removeItem('fixture.failUpload'));
  await send(page).click();
  await expect(replies(page)).toHaveText('Fixture reply to Check the proof');
  expect(await sent(page)).toEqual(['Check the proof']);
});

/** A fresh, signed-in page with the device-local appearance choices from Settings › Appearance already saved. */
async function startWith(browser: Browser, preferences: Record<string, string>) {
  const page = await (await browser.newContext()).newPage();
  await page.addInitScript((state) => localStorage.setItem('kai.preferences', JSON.stringify({ state, version: 1 })), preferences);
  await start(page);
  return page;
}

test('reads replies and messages at the chat text size chosen in Settings', async ({ browser }) => {
  const sizes: Record<string, { reply: number; message: number }> = {};
  for (const textSize of ['compact', 'default', 'large']) {
    const page = await startWith(browser, { textSize });
    await messageBox(page).fill('Size check');
    await send(page).click();
    await expect(replies(page)).toHaveText('Fixture reply to Size check');
    const px = (locator: ReturnType<Page['getByText']>) => locator.evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
    sizes[textSize] = {
      reply: await px(replies(page)),
      message: await px(page.getByRole('article', { name: 'Message from user' }).getByText('Size check', { exact: true })),
    };
    await page.context().close();
  }
  expect(sizes.compact.reply).toBeLessThan(sizes.default.reply);
  expect(sizes.default.reply).toBeLessThan(sizes.large.reply);
  expect(sizes.compact.message).toBeLessThan(sizes.default.message);
  expect(sizes.default.message).toBeLessThan(sizes.large.message);
});

test('stops transitions when Settings says always reduce motion', async ({ browser }) => {
  const longest = (page: Page) => send(page).evaluate((node) => Math.max(...getComputedStyle(node).transitionDuration.split(',').map((part) => parseFloat(part))));
  const follow = await startWith(browser, { motion: 'follow' });
  expect(await longest(follow)).toBeGreaterThan(0.01);
  await follow.context().close();
  const reduce = await startWith(browser, { motion: 'reduce' });
  await expect(reduce.locator('html')).toHaveAttribute('data-motion', 'reduce');
  expect(await longest(reduce)).toBeLessThan(0.001);
  await reduce.context().close();
});

test('names the agent beside its avatar, and writes tool steps as body text', async ({ page }) => {
  await installFixture(page);
  // Held open: the steps show while the reply is being written.
  await page.addInitScript(() => { sessionStorage.setItem('fixture.tools', 'on'); sessionStorage.setItem('fixture.hold', 'on'); });
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in with your browser' }).click();
  await messageBox(page).fill('Look it up');
  await send(page).click();
  const reply = page.getByRole('article', { name: 'kAI' });
  await expect(reply.getByText('Fixture reply to Look it up')).toBeVisible();
  const box = async (locator: Locator) => (await locator.boundingBox())!;
  const avatar = await box(reply.locator('.astryx-avatar').first());
  const name = reply.locator('[aria-hidden="true"]').getByText('kAI', { exact: true });
  const nameBox = await box(name);
  // The name reads at body size and its middle meets the avatar's middle.
  await expect(name).toHaveCSS('font-size', '16px');
  expect(Math.abs((nameBox.y + nameBox.height / 2) - (avatar.y + avatar.height / 2))).toBeLessThan(2);
  // The reply starts where the name starts.
  expect(Math.abs((await box(reply.getByText('Fixture reply to Look it up'))).x - nameBox.x)).toBeLessThan(1);
  // A tool step is words in the body font at body size, not small code.
  const step = reply.getByText('Searched the web', { exact: true });
  await expect(step).toHaveCSS('font-size', '16px');
  expect(await step.evaluate((e) => getComputedStyle(e).fontFamily)).not.toMatch(/mono/i);
});

test('shows six sources in two rows of three, cuts long lines short, and shows the whole title and link on hover', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await installFixture(page);
  // Held open: the sources show while the reply is being written.
  await page.addInitScript(() => { sessionStorage.setItem('fixture.webSources', 'on'); sessionStorage.setItem('fixture.hold', 'on'); });
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in with your browser' }).click();
  await messageBox(page).fill('Markets');
  await send(page).click();
  const sources = page.locator('section[aria-label="Sources"]');
  const cards = sources.getByRole('button', { name: /^Source \d/ });
  await expect(cards).toHaveCount(6);
  await expect(sources.getByRole('button', { name: '+2 more sources' })).toBeVisible();
  await settled(page);
  const tops = await cards.evaluateAll((buttons) => buttons.map((button) => Math.round(button.parentElement!.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(2);
  expect(tops.filter((top) => top === tops[0])).toHaveLength(3);
  // The title stops at the card's edge with an ellipsis instead of running past it.
  const title = sources.getByText(/^Source 1: a long/).first();
  const fits = await title.evaluate((text) => {
    const card = text.closest('[class]:has(> button)') ?? text.parentElement!;
    return { cut: text.scrollWidth > text.clientWidth, inside: text.getBoundingClientRect().right <= card.getBoundingClientRect().right + 0.5 };
  });
  expect(fits).toEqual({ cut: true, inside: true });
  await title.hover();
  const tip = page.getByRole('tooltip');
  // It waits before it shows, then fades in.
  await expect(tip).toBeAttached();
  const timing = await tip.evaluate((element) => {
    const popup = element.closest('.astryx-tooltip')!;
    const { animationDelay, animationDuration, animationFillMode } = getComputedStyle(popup);
    return { animationDelay, animationDuration, animationFillMode };
  });
  expect(timing).toEqual({ animationDelay: '0.4s', animationDuration: '0.4s', animationFillMode: 'backwards' });
  await expect.poll(() => tip.evaluate((element) => getComputedStyle(element.closest('.astryx-tooltip')!).opacity)).toBe('1');
  await expect(tip).toContainText('Source 1: a long headline that runs well past the width of one card in the reply');
  await expect(tip).toContainText('https://news1.example.com/markets/2026/a-very-long-article-path-1');
});

/** The docked side panel showing a file. */
const filePanel = (page: Page, name: string) => page.getByRole('complementary', { name: `Artifact: ${name}` });

test('a file the agent writes opens by itself beside the chat, the newest one, and leaves the cursor in the message box', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await start(page, { hold: 'on', liveFiles: 'on' });
  await messageBox(page).fill('Make the files');
  await page.keyboard.press('Enter');

  // The reply is still being written, and its newest file is open; the cursor stays where the person was typing.
  await expect(filePanel(page, 'suppliers.json')).toBeVisible();
  await expect(page.getByText('Writing', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Message kAI');

  // A list of records is a table, a column per key; nested values read as JSON.
  const table = filePanel(page, 'suppliers.json').getByRole('table');
  await expect(table.getByRole('columnheader')).toHaveText(['name', 'country', 'score', 'tags']);
  await expect(table.getByRole('cell', { name: 'Acme' })).toBeVisible();
  await expect(table.getByRole('cell', { name: '["audit","late"]' })).toBeVisible();
  await expect(filePanel(page, 'suppliers.json').getByText('2 items')).toBeVisible();

  // Once closed it stays closed: the reply ending (which lists its files again) does not open it, nor does showing the chat again.
  await filePanel(page, 'suppliers.json').getByRole('button', { name: 'Close artifact panel' }).click();
  await release(page);
  await expect(page.getByText('Writing', { exact: true })).toBeHidden();
  await expect(page.getByRole('complementary', { name: /^Artifact:/ })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Fixture reply to Make the files')).toBeVisible();
  await expect(page.getByRole('complementary', { name: /^Artifact:/ })).toHaveCount(0);
});

test('shows an HTML file as a page with scripts off and nothing from other sites, or as its source', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const outside: { url: string; failure?: string }[] = [];
  page.on('request', (request) => { if (request.url().includes('outside.example')) outside.push({ url: request.url() }); });
  page.on('requestfailed', (request) => {
    const entry = outside.find((item) => item.url === request.url());
    if (entry) entry.failure = request.failure()?.errorText;
  });
  const responses: string[] = [];
  page.on('response', (response) => { if (response.url().includes('outside.example')) responses.push(response.url()); });
  await start(page, { hold: 'on', liveFiles: 'on' });
  await messageBox(page).fill('Make the files');
  await send(page).click();
  await expect(filePanel(page, 'suppliers.json')).toBeVisible();
  await page.getByText('report.html', { exact: true }).first().click();

  const panel = filePanel(page, 'report.html');
  const frame = panel.locator('iframe[title="Page preview"]');
  await expect(frame).toHaveAttribute('sandbox', '');
  const inside = frame.contentFrame();
  await expect(inside.getByRole('heading', { name: 'Quarterly report' })).toBeVisible();
  // The script never ran, and the outside style sheet and image never reached the network.
  await expect(inside.locator('#note')).toHaveText('Static text');
  await expect.poll(() => outside.length).toBe(2);
  expect(outside.every((item) => item.failure === 'csp')).toBe(true);
  expect(responses).toEqual([]);
  await expect(panel.getByText('Scripts, forms, links and anything from other sites are off in this preview.')).toBeVisible();

  // The source is a click away.
  await panel.getByRole('radio', { name: 'Source' }).click();
  await expect(frame).toHaveCount(0);
  await expect(panel.getByLabel('File contents')).toContainText('<script>');
});

test('the docked panel starts at half the page, and its edge drags, steps with the keys and goes back to half', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await start(page, { hold: 'on', liveFiles: 'on' });
  await messageBox(page).fill('Make the files');
  await send(page).click();
  const panel = filePanel(page, 'suppliers.json');
  await expect(panel).toBeVisible();

  const main = (await page.locator('#astryx-app-shell-main').boundingBox())!;
  const half = main.width / 2;
  const width = async () => (await panel.boundingBox())!.width;
  expect(Math.abs(await width() - half)).toBeLessThanOrEqual(2);

  const edge = page.getByRole('separator', { name: 'Resize panel' });
  await edge.focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  expect(Math.abs(await width() - half)).toBeGreaterThan(8);
  await page.keyboard.press('Enter');
  expect(Math.abs(await width() - half)).toBeLessThanOrEqual(2);

  // Dragged as far as it goes, the conversation keeps at least 560 px.
  const box = (await edge.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(main.x + 100, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  expect(main.width - await width()).toBeGreaterThanOrEqual(558);
  await edge.dblclick();
  expect(Math.abs(await width() - half)).toBeLessThanOrEqual(2);
});

test('a reply lists its files one per row, full width, above its sources', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await start(page, { hold: 'on', liveFiles: 'on', webSources: 'on' });
  await messageBox(page).fill('Weather report');
  await send(page).click();
  const reply = page.getByRole('article', { name: 'kAI' });
  const files = reply.getByRole('region', { name: 'Files' }).or(reply.locator('section[aria-label="Files"]')).first();
  const sources = reply.getByRole('region', { name: 'Sources' }).or(reply.locator('section[aria-label="Sources"]')).first();
  await expect(files).toBeVisible();
  await expect(sources).toBeVisible();

  const list = (await files.boundingBox())!;
  // The cards themselves (each holds a button that opens the file).
  const rows = ['report.html', 'suppliers.json'].map((name) => files.locator('.astryx-clickable-card').filter({ has: page.getByRole('button', { name }) }));
  const [first, second] = await Promise.all(rows.map(async (row) => (await row.boundingBox())!));
  // One per row: the second sits under the first, and each spans the list.
  expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
  for (const row of [first, second]) expect(Math.abs(row.width - list.width)).toBeLessThanOrEqual(1);
  // The files come before the sources.
  expect(list.y + list.height).toBeLessThanOrEqual((await sources.boundingBox())!.y);
});

test('a hovered card is lighter than the page around it in dark mode', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await start(page, { hold: 'on', liveFiles: 'on', webSources: 'on' });
  await messageBox(page).fill('Weather report');
  await send(page).click();
  // Not the newest file: that one is open, so its card is blue.
  const card = page.locator('.astryx-clickable-card').filter({ has: page.getByRole('button', { name: 'report.html' }) });
  await card.hover();
  const box = (await card.boundingBox())!;
  // One pixel inside the card's bottom edge, and one just outside it.
  const brightness = async (y: number) => {
    const image = await page.screenshot({ clip: { x: box.x + box.width / 2, y, width: 1, height: 1 } });
    return page.evaluate(async (data) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]));
      const context = new OffscreenCanvas(1, 1).getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, 1, 1).data[0];
    }, image.toString('base64'));
  };
  await expect.poll(async () => await brightness(box.y + box.height - 4) - await brightness(box.y + box.height + 3)).toBeGreaterThan(15);
});

test('remembers the explicit agent for new chats until the user selects kAI', async ({ page }) => {
  await installFixture(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in with your browser' }).click();
  const picker = page.getByRole('combobox', { name: /Agent for this chat/ });
  await messageBox(page).fill('First chat');
  await send(page).click();
  await expect(replies(page)).toHaveText('Fixture reply to First chat');
  await picker.click();
  await page.getByRole('option', { name: /Research assistant/ }).click();
  await page.getByRole('button', { name: /^New chat/ }).click();
  await expect(page).toHaveURL(/#\/chat$/);
  await expect(picker).toContainText('Research assistant');
  await page.reload();
  await expect(picker).toContainText('Research assistant');
  await picker.click();
  await page.getByRole('option', { name: /^kAI/ }).click();
  await expect(picker).toContainText('kAI');
  await page.reload();
  await expect(picker).toContainText('kAI');
});

test('an explicit agent link persists without overriding a later picker change on reload', async ({ page }) => {
  await installFixture(page);
  await page.goto('/#/chat?agent=reviewer');
  await page.getByRole('button', { name: 'Sign in with your browser' }).click();
  const picker = page.getByRole('combobox', { name: /Agent for this chat/ });
  await expect(picker).toContainText('Research assistant');
  await expect(page).toHaveURL(/#\/chat$/);
  await page.reload();
  await expect(picker).toContainText('Research assistant');
  await picker.click();
  await page.getByRole('option', { name: /^kAI/ }).click();
  await page.reload();
  await expect(messageBox(page)).toBeVisible();
});
