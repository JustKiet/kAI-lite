import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  behave, openedExternally, release, requests, stored, unexpectedRequests, workspaceFixture,
  type WorkspaceFixtureOptions,
} from './workspace-fixture';
import { settled } from './motion';

/** A toast: Astryx's viewport wraps each one in an element marked `data-toast-id`; the text is also copied into a hidden live region. */
const toast = (page: Page, text: string | RegExp) => page.locator('[data-toast-id]').filter({ hasText: text });
/** Astryx keeps one empty assertive live region (role=alert) in the page, so an alert with something to say is the one with text. */
const alert = (page: Page) => page.getByRole('alert').filter({ hasText: /\S/ });

/** Signs in on `path` and waits for the shell. */
async function open(page: Page, path: string, options: WorkspaceFixtureOptions = {}) {
  await workspaceFixture(page, options);
  await page.goto(`/#${path}`);
  await page.getByRole('button', { name: /Sign in with your browser|Đăng nhập bằng trình duyệt/ }).click();
}

/** The list pane of a screen: Astryx marks it as a navigation landmark named for the screen. */
const pane = (page: Page, name: string) => page.getByRole('navigation', { name, exact: true });
/** The rows of a list pane (its header holds the "New …" link too). */
const rowsOf = (list: Locator) => list.getByRole('list').getByRole('link');
/** One row with what sits beside its link (markers and status are not part of the link). */
const rowOf = (list: Locator, text: string | RegExp) => list.getByRole('listitem').filter({ hasText: text });
/** The shell's own navigation, whose links share their names with the screens' breadcrumbs. */
const sidebar = (page: Page) => page.getByRole('navigation', { name: /^(Primary|Điều hướng chính)$/ });
const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const save = (page: Page) => page.getByRole('button', { name: 'Save', exact: true });
/** A screen has exactly one page heading, and it says `text`. */
async function expectTitle(page: Page, text: string) {
  await expect(heading(page)).toHaveCount(1);
  await expect(heading(page)).toHaveText(text);
}
/** What the fake service was asked to change: everything but reads. */
async function changes(page: Page) {
  return (await requests(page)).filter(({ method }) => method !== 'GET').map(({ method, path, body }) => ({ method, path, body }));
}
/** Moves on to another screen through the sidebar, like a person would. */
const goTo = (page: Page, name: 'Agents' | 'Skills' | 'Connectors') => sidebar(page).getByRole('link', { name, exact: true }).click();

test('supports read-only shared agents, personal copies, authored skills, and ZIP import', async ({ page }) => {
  await open(page, '/agents/shared');
  await expect(page.getByText('Shared with you.', { exact: false })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Instructions' })).toHaveAttribute('readonly', '');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Duplicate to customize' }).click();
  await page.getByRole('textbox', { name: 'Instructions' }).fill('Review an updated source');
  await page.getByRole('radio', { name: 'High' }).click();
  await expect(page.getByText('2 unsaved changes')).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(toast(page, 'Saved.')).toBeVisible();
  await page.getByRole('link', { name: 'Start a chat' }).click();
  await expect(page.getByRole('combobox', { name: /Agent for this chat/ }).first()).toContainText('Shared reviewer (copy)');

  await page.getByRole('link', { name: 'Skills', exact: true }).click();
  await page.getByRole('link', { name: 'New skill' }).click();
  await page.getByRole('textbox', { name: 'Display name' }).fill('Review notes');
  await page.getByRole('textbox', { name: 'Command', exact: true }).fill('review');
  await page.getByRole('textbox', { name: 'Description' }).fill('Review a document');
  await page.getByRole('textbox', { name: 'Instructions' }).fill('Read and summarize the notes.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'SKILL.md', exact: true }).click();
  await expect(page.getByText('Stored skill contents')).toBeVisible();
  await page.getByRole('link', { name: 'New skill' }).click();
  // Navigation renders as a transition: wait for the new form, or the next steps land in the previous skill's editor.
  await expect(page.getByRole('heading', { level: 1, name: 'New skill' })).toBeVisible();
  await page.locator('input[type=file]').setInputFiles({ name: 'broken.zip', mimeType: 'application/zip', buffer: Buffer.from('invalid archive') });
  await expect(page.getByRole('textbox', { name: 'Display name' })).toHaveValue('broken');
  await page.getByRole('textbox', { name: 'Display name' }).fill('Imported bundle');
  await page.getByRole('button', { name: 'Import ZIP' }).click();
  await expect(alert(page)).toContainText('Couldn’t import the ZIP.');
  await page.locator('input[type=file]').setInputFiles({ name: 'bundle.zip', mimeType: 'application/zip', buffer: Buffer.from('fixture archive') });
  await page.getByRole('button', { name: 'Import ZIP' }).click();
  await expect(page.getByRole('heading', { name: 'Imported bundle' })).toBeVisible();
  await page.getByRole('link', { name: 'Agents', exact: true }).click();
  await page.getByRole('link', { name: /Shared reviewer \(copy\)/ }).click();
  await page.getByRole('button', { name: 'Add a skill' }).click();
  await page.getByRole('menuitem', { name: /Review notes/ }).click();
  await expect(page.getByText('1 unsaved change')).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove Review notes' })).toBeVisible();
});

test('probes a server and supports credential setup, OAuth return, and local cancellation', async ({ page }) => {
  await open(page, '/connectors/new');
  await page.getByRole('textbox', { name: 'Name' }).fill('Documentation server');
  await page.getByRole('textbox', { name: 'Server URL' }).fill('https://mcp.example/stream');
  await page.getByRole('radio', { name: 'Token or key' }).check({ force: true });
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(page.getByText('1 tool found.')).toBeVisible();
  await page.getByRole('button', { name: 'Add and connect' }).click();
  await page.getByLabel('Your token').fill('test-only-credential');
  await page.getByRole('button', { name: 'Connect and test' }).click();
  await expect(page.getByRole('button', { name: 'Disconnect' })).toBeVisible();
  await expect(page.getByText('read_summary')).toBeVisible();
  // The add dialog has its own Test button and stays in the page while it animates out.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Connection OK' })).toBeVisible();
  await page.getByRole('link', { name: /Provider connector/ }).click();
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(toast(page, 'Connector authorized.')).toBeVisible();
  await page.getByRole('button', { name: 'Reconnect', exact: true }).first().click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(toast(page, 'Stopped waiting for the browser.')).toBeVisible();
});

test('lists group what each screen holds by who can use it, with one page heading per screen', async ({ page }) => {
  await open(page, '/agents', { seed: 'full' });
  const agents = pane(page, 'Agents');
  await expectTitle(page, 'Agents');
  await expect(rowsOf(agents)).toHaveCount(4);
  for (const group of ['Everyone in Northwind', 'Group · Procurement', 'Only me']) await expect(agents.getByText(group)).toBeVisible();
  await expect(rowOf(agents, /Hidden pilot/).getByText('Hidden', { exact: true })).toBeVisible();
  await expect(rowOf(agents, /Hidden pilot/)).toContainText('Fast model');
  await expect(rowOf(agents, /Contract reviewer/).getByText('Hidden', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Select an agent' })).toBeVisible();
  await agents.getByRole('link', { name: /Contract reviewer/ }).click();
  await expectTitle(page, 'Contract reviewer');
  await expect(agents.getByRole('link', { name: /Contract reviewer/ })).toHaveAttribute('aria-current', /.+/);

  await goTo(page, 'Skills');
  const skills = pane(page, 'Skills');
  await expectTitle(page, 'Skills');
  await expect(rowsOf(skills)).toHaveCount(3);
  await expect(rowOf(skills, /Contract bundle/).getByText('ZIP', { exact: true })).toBeVisible();
  await expect(rowOf(skills, /Contract bundle/).getByText('Hidden', { exact: true })).toBeVisible();
  await expect(rowOf(skills, /Brand voice/).getByText('ZIP', { exact: true })).toHaveCount(0);
  await expect(skills.getByRole('link', { name: /Review notes/ })).toContainText('/review');
  await expect(page.getByRole('heading', { name: 'Select a skill' })).toBeVisible();
  await skills.getByRole('link', { name: /Brand voice/ }).click();
  await expectTitle(page, 'Brand voice');

  await goTo(page, 'Connectors');
  const connectors = pane(page, 'Connectors');
  await expectTitle(page, 'Connectors');
  await expect(connectors.getByText('Your servers')).toBeVisible();
  await expect(connectors.getByText('Built in')).toBeVisible();
  await expect(rowsOf(connectors)).toHaveCount(6);
  await expect(rowOf(connectors, /Jira/)).toContainText('Expired');
  await expect(rowOf(connectors, /Documentation server/)).toContainText('Connected');
  await expect(rowOf(connectors, /Web search/)).toContainText('Public');
  await expect(page.getByRole('heading', { name: 'Select a connector' })).toBeVisible();
  await connectors.getByRole('link', { name: /Web search/ }).click();
  await expectTitle(page, 'Web search');
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('says so when there is nothing yet and still offers to add one', async ({ page }) => {
  await open(page, '/agents', { seed: 'empty' });
  await expect(page.getByRole('heading', { name: 'No agents yet' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'New agent' })).toBeVisible();
  await goTo(page, 'Skills');
  await expect(page.getByRole('heading', { name: 'No skills yet' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'New skill' })).toBeVisible();
  await goTo(page, 'Connectors');
  await expect(page.getByRole('link', { name: 'Marketplace' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Add server' })).toBeVisible();
  await expectTitle(page, 'Connectors');

  // With nothing in the catalog, a new agent has nothing to attach.
  await page.getByRole('link', { name: 'Agents', exact: true }).first().click();
  await page.getByRole('link', { name: 'New agent' }).click();
  await expectTitle(page, 'New agent');
  await expect(page.getByRole('button', { name: 'Add a skill' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Add a connector · 0 available' })).toBeDisabled();
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('shows placeholders while a screen loads', async ({ page }) => {
  await open(page, '/agents/contracts', { seed: 'full', behaviour: { holdLists: true, holdDetail: true } });
  await expect(page.getByRole('status', { name: 'Loading…' })).toHaveCount(2);
  await expectTitle(page, 'Loading…');
  await release(page);
  await expectTitle(page, 'Contract reviewer');
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Contract reviewer');
  await expect(page.getByRole('status', { name: 'Loading…' })).toHaveCount(0);
  await expect(rowsOf(pane(page, 'Agents'))).toHaveCount(4);
});

test('a list that cannot be read says so and loads again on Try again', async ({ page }) => {
  await open(page, '/skills', { seed: 'full', behaviour: { failLists: true } });
  const skills = pane(page, 'Skills');
  await expect(skills.getByRole('alert')).toContainText('Couldn’t load this view.');
  await expectTitle(page, 'Skills');
  await behave(page, { failLists: false });
  await skills.getByRole('button', { name: 'Try again' }).click();
  await expect(rowsOf(skills)).toHaveCount(3);
  await expect(skills.getByRole('alert')).toHaveCount(0);
});

test('a record that cannot be read keeps its name in the header and loads again on Try again', async ({ page }) => {
  await open(page, '/connectors/docs', { seed: 'full', behaviour: { failDetail: true } });
  await expect(alert(page)).toContainText('Couldn’t load this view.');
  await expectTitle(page, 'Documentation server');
  await behave(page, { failDetail: false });
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('https://docs.example/mcp')).toBeVisible();
  await expect(alert(page)).toHaveCount(0);

  await goTo(page, 'Skills');
  await behave(page, { failDetail: true });
  await pane(page, 'Skills').getByRole('link', { name: /Review notes/ }).click();
  await expect(alert(page)).toContainText('Couldn’t load this view.');
  await expectTitle(page, 'Review notes');
  await behave(page, { failDetail: false });
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('textbox', { name: 'Command', exact: true })).toHaveValue('review');
});

test('creates an agent: Save waits for a name and a model, the model sets the limits, attachments go with the save', async ({ page }) => {
  await open(page, '/agents/new', { seed: 'full' });
  await expectTitle(page, 'New agent');
  await expect(save(page)).toBeDisabled();
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Contract helper');
  await expect(save(page)).toBeDisabled();
  await page.getByRole('combobox', { name: 'Model', exact: true }).click();
  await page.getByRole('option', { name: /Fast model/ }).click();
  await expect(save(page)).toBeEnabled();
  await expect(page.getByText('2 unsaved changes')).toBeVisible();

  const tokens = page.getByRole('textbox', { name: 'Max output tokens' });
  await tokens.fill('999999999');
  // A field's error is also read out: Astryx copies it into a live region.
  await expect(alert(page)).toContainText('This model allows up to 32,000 tokens.');
  await expect(save(page)).toBeDisabled();
  await tokens.fill('2000');
  await expect(alert(page)).toHaveCount(0);
  await expect(save(page)).toBeEnabled();
  await expect(page.getByRole('slider', { name: 'Temperature' })).toBeEnabled();

  await page.getByRole('button', { name: 'Add a skill' }).click();
  await page.getByRole('menuitem', { name: /Review notes/ }).click();
  await expect(page.getByRole('button', { name: 'Remove Review notes' })).toBeVisible();
  await page.getByRole('button', { name: /^Add a connector/ }).click();
  await page.getByRole('menuitem', { name: /Documentation server/ }).click();
  await expect(page.getByRole('button', { name: /^Add a connector · 4 available/ })).toBeVisible();
  const access = page.getByRole('radiogroup', { name: 'Tool access for Documentation server' });
  await expect(access.getByRole('radio', { name: /^All tools/ })).toBeChecked();
  await access.getByRole('radio', { name: 'Only these' }).check({ force: true });
  for (const tool of ['list_sections', 'read_summary', 'find_owner', 'recent_changes', 'open_issue', 'export_page']) {
    await page.getByRole('checkbox', { name: tool, exact: true }).uncheck({ force: true });
  }
  await expect(page.getByRole('button', { name: /Documentation server.*2 of 8 tools/ })).toBeVisible();

  await page.getByRole('combobox', { name: 'Visible to' }).click();
  await expect(page.getByRole('option')).toHaveText(['Only me', 'Group · Procurement']);
  await page.getByRole('option', { name: 'Group · Procurement' }).click();
  await save(page).click();

  await expect(toast(page, 'Saved.')).toContainText('Contract helper');
  await expectTitle(page, 'Contract helper');
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  await expect(rowOf(pane(page, 'Agents'), /Contract helper/)).toBeVisible();
  const written = await changes(page);
  expect(written[0]).toMatchObject({
    method: 'POST', path: '/agents',
    body: { name: 'Contract helper', model_name: 'fast', max_tokens: 2000, visibility: 'GROUP', group_id: 'group' },
  });
  expect(written).toContainEqual({ method: 'POST', path: '/agents/created-agent/skills/review', body: null });
  expect(written).toContainEqual({ method: 'PUT', path: '/agents/created-agent/connectors/docs', body: { enabled_tools: ['search_pages', 'read_page'] } });
  expect((await stored(page)).attachedConnectors['created-agent']).toEqual([{ connector: 'docs', enabled_tools: ['search_pages', 'read_page'] }]);
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('edits an agent, counts the changes, discards them, and saves only what changed with Ctrl+S or Save', async ({ page }) => {
  await open(page, '/agents/contracts', { seed: 'full' });
  await expectTitle(page, 'Contract reviewer');
  const description = page.getByRole('textbox', { name: 'Description', exact: true });
  await expect(description).toHaveValue('Checks supplier contracts against the clause library');
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toContainText('Reasoning model');
  await expect(page.getByRole('radio', { name: 'High' })).toBeChecked();
  await expect(page.getByRole('slider', { name: 'Temperature' })).toBeDisabled();
  await expect(page.getByText('This model doesn’t use temperature.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Instructions', exact: true })).toHaveValue(/^Review the contract clause by clause/);
  await expect(page.getByText('89 characters')).toBeVisible();
  await expect(save(page)).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Discard' })).toHaveCount(0);

  await page.getByRole('radio', { name: 'Low' }).click();
  await expect(page.getByText('1 unsaved change')).toBeVisible();
  await description.fill('Checks supplier contracts');
  await expect(page.getByText('2 unsaved changes')).toBeVisible();
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(description).toHaveValue('Checks supplier contracts against the clause library');
  await expect(page.getByRole('radio', { name: 'High' })).toBeChecked();
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  expect(await changes(page)).toEqual([]);

  // Ctrl+S saves from inside a field.
  await description.fill('Checks supplier contracts');
  await description.press('ControlOrMeta+s');
  await expect(toast(page, 'Saved.')).toContainText('Contract reviewer');
  await expect(save(page)).toBeDisabled();
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  const [patch, ...rest] = await changes(page);
  expect(rest).toEqual([]);
  expect(patch).toMatchObject({ method: 'PATCH', path: '/agents/contracts', body: { name: 'Contract reviewer', description: 'Checks supplier contracts', reasoning_effort: 'high' } });
  // The model did not change, and this one has no temperature: neither is sent.
  expect(patch.body).not.toHaveProperty('model_name');
  expect(patch.body).not.toHaveProperty('temperature');

  // A failed save keeps the changes and says so; the next try goes through.
  await behave(page, { failSave: true });
  await page.getByRole('radio', { name: 'Medium' }).click();
  await save(page).click();
  await expect(alert(page)).toContainText('Couldn’t save the change. Try again.');
  await expect(page.getByText('1 unsaved change')).toBeVisible();
  await behave(page, { failSave: false });
  await save(page).click();
  await expect(toast(page, 'Saved.')).toHaveCount(2);
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  await expect(alert(page)).toHaveCount(0);
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('sets temperature and token limits for a model that allows them, puts the default back, and unhides', async ({ page }) => {
  await open(page, '/agents/pilot', { seed: 'full' });
  await expectTitle(page, 'Hidden pilot');
  const temperature = page.getByRole('slider', { name: 'Temperature' });
  await expect(temperature).toBeEnabled();
  await expect(temperature).toHaveAttribute('aria-valuenow', '0.4');
  await expect(page.getByRole('textbox', { name: 'Max output tokens' })).toHaveValue('2000');
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expect(page.getByRole('switch', { name: 'Hidden from members' })).toBeChecked();
  await temperature.focus();
  await page.keyboard.press('ArrowRight');
  await expect(temperature).toHaveAttribute('aria-valuenow', '0.45');
  await expect(page.getByText('1 unsaved change')).toBeVisible();
  await page.getByText('Reset to 1.00').click();
  await expect(temperature).toHaveAttribute('aria-valuenow', '1');
  // A limit that was set can be changed but not cleared: the service has no way to unset it.
  const tokens = page.getByRole('textbox', { name: 'Max output tokens' });
  await tokens.fill('');
  await expect(alert(page)).toContainText('Once set, it can’t be cleared. Enter a number.');
  await expect(save(page)).toBeDisabled();
  await tokens.fill('1.5');
  await expect(alert(page)).toContainText('Enter a whole number, 1 or more.');
  await tokens.fill('1500');
  await expect(alert(page)).toHaveCount(0);
  await page.getByRole('switch', { name: 'Hidden from members' }).uncheck({ force: true });
  await expect(page.getByText('3 unsaved changes')).toBeVisible();
  await save(page).click();
  await expect(toast(page, 'Saved.')).toBeVisible();
  const [patch] = await changes(page);
  expect(patch).toMatchObject({ method: 'PATCH', path: '/agents/pilot', body: { temperature: 1, max_tokens: 1500, hidden_from_members: false } });
  // A pilot nobody is hidden from can be chatted with now.
  await expect(page.getByRole('link', { name: 'Start a chat' })).toBeVisible();
  await expect(rowOf(pane(page, 'Agents'), /Hidden pilot/).getByText('Hidden', { exact: true })).toHaveCount(0);
});

test('narrows a connector to chosen tools, removes another, and saves the attachments with the agent', async ({ page }) => {
  await open(page, '/agents/contracts', { seed: 'full' });
  const docs = page.getByRole('radiogroup', { name: 'Tool access for Documentation server' });
  await expect(docs.getByRole('radio', { name: 'Only these' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'search_pages', exact: true })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'list_sections', exact: true })).not.toBeChecked();
  await expect(page.getByRole('button', { name: /Documentation server.*2 of 8 tools/ })).toBeVisible();
  await page.getByRole('checkbox', { name: 'list_sections', exact: true }).check({ force: true });
  await expect(page.getByRole('button', { name: /Documentation server.*3 of 8 tools/ })).toBeVisible();

  // The server that needs a reconnect starts open, with the banner; leaving it out of the agent is one click.
  await expect(page.getByText('Your connection to Jira needs attention')).toBeVisible();
  await page.getByRole('button', { name: 'Remove from this agent' }).nth(1).click();
  await expect(page.getByRole('button', { name: /^Jira/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Add a connector · 4 available/ })).toBeVisible();
  await expect(page.getByText('2 unsaved changes')).toBeVisible();

  // A card folds away; its choices stay.
  await page.getByRole('button', { name: /^Documentation server/ }).click();
  await expect(docs).toBeHidden();
  await page.getByRole('button', { name: /^Documentation server/ }).click();
  await expect(page.getByRole('checkbox', { name: 'list_sections', exact: true })).toBeChecked();

  await page.getByRole('button', { name: 'Remove Contract bundle' }).click();
  await expect(page.getByText('3 unsaved changes')).toBeVisible();
  await save(page).click();
  await expect(toast(page, 'Saved.')).toBeVisible();
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  const written = await changes(page);
  expect(written).toHaveLength(3);
  expect(written).toContainEqual({ method: 'PUT', path: '/agents/contracts/connectors/docs', body: { enabled_tools: ['search_pages', 'read_page', 'list_sections'] } });
  expect(written).toContainEqual({ method: 'DELETE', path: '/agents/contracts/connectors/jira', body: null });
  expect(written).toContainEqual({ method: 'DELETE', path: '/agents/contracts/skills/bundle', body: null });
  const now = await stored(page);
  expect(now.attachedConnectors.contracts).toEqual([{ connector: 'docs', enabled_tools: ['search_pages', 'read_page', 'list_sections'] }]);
  expect(now.attachedSkills.contracts).toEqual([]);

  // Back to every tool, including those added later: the service is told "all" with a null list.
  await docs.getByRole('radio', { name: /^All tools/ }).check({ force: true });
  await expect(page.getByRole('button', { name: /Documentation server.*All 8 tools/ })).toBeVisible();
  await save(page).click();
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  expect((await stored(page)).attachedConnectors.contracts).toEqual([{ connector: 'docs', enabled_tools: null }]);
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('shows an agent shared with you as a summary and lets you make your own copy', async ({ page }) => {
  await open(page, '/agents/research', { seed: 'full' });
  await expectTitle(page, 'Research assistant');
  await expect(page.getByText('Shared with you.')).toBeVisible();
  await expect(save(page)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Start a chat' })).toHaveAttribute('href', '#/chat?agent=research');
  await expect(page.getByText('Answers questions from the document library')).toBeVisible();
  const fact = (label: string) => page.getByRole('term').filter({ hasText: label }).locator('xpath=following-sibling::*[1]');
  await expect(fact('Visible to')).toHaveText('Everyone in Northwind');
  await expect(fact('Model')).toHaveText('Reasoning model · openai');
  await expect(fact('Reasoning')).toHaveText('Medium');
  await expect(fact('Temperature')).toHaveText('Model default');
  await expect(fact('Max output')).toHaveText('Model default');

  const prompt = page.getByRole('textbox', { name: 'Instructions', exact: true });
  await expect(prompt).toHaveAttribute('readonly', '');
  await expect(prompt).toHaveValue(/^You answer questions using the documents/);
  const more = page.getByRole('button', { name: 'Show all instructions' });
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  const closed = (await prompt.boundingBox())!.height;
  await more.click();
  await expect(page.getByRole('button', { name: 'Show fewer instructions' })).toHaveAttribute('aria-expanded', 'true');
  expect((await prompt.boundingBox())!.height).toBeGreaterThan(closed);

  await expect(page.getByText('Documents', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('No skills are attached.')).toBeVisible();

  await page.keyboard.press('ControlOrMeta+s');
  await page.getByRole('button', { name: 'Duplicate to customize' }).click();
  await expectTitle(page, 'Research assistant (copy)');
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Research assistant (copy)');
  await expect(save(page)).toBeDisabled();
  await expect(rowOf(pane(page, 'Agents'), /Research assistant \(copy\)/)).toBeVisible();
  expect((await changes(page)).map(({ method, path }) => `${method} ${path}`)).toEqual(['POST /agents/research/duplicate']);

  // The copy is the person's own; a copy that cannot be made says so and stays on the summary.
  await goTo(page, 'Agents');
  await pane(page, 'Agents').getByRole('link', { name: /^Research assistant Reasoning model$/ }).click();
  await behave(page, { failSave: true });
  await page.getByRole('button', { name: 'Duplicate to customize' }).click();
  await expect(alert(page)).toContainText('Couldn’t save the change. Try again.');
  await expectTitle(page, 'Research assistant');
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('asks before deleting an agent, names it, and reports a failure in place', async ({ page }) => {
  await open(page, '/agents/drafts', { seed: 'full' });
  await expectTitle(page, 'My drafts');
  const menu = async () => {
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Delete agent' }).click();
  };
  const dialog = page.getByRole('alertdialog', { name: 'Delete “My drafts”?' });
  await menu();
  await expect(dialog).toContainText('It is removed for everyone who can use it. This can’t be undone.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await changes(page)).toEqual([]);

  await menu();
  await behave(page, { failDelete: true });
  await dialog.getByRole('button', { name: 'Delete agent' }).click();
  await expect(dialog).toContainText('Couldn’t save the change. Try again.');
  await expect(dialog.getByRole('button', { name: 'Delete agent' })).toBeEnabled();
  await behave(page, { failDelete: false });
  await dialog.getByRole('button', { name: 'Delete agent' }).click();
  await expect(dialog).toHaveCount(0);
  await expectTitle(page, 'Agents');
  await expect(page.getByRole('heading', { name: 'Select an agent' })).toBeVisible();
  await expect(rowOf(pane(page, 'Agents'), /My drafts/)).toHaveCount(0);
  await expect(rowsOf(pane(page, 'Agents'))).toHaveCount(3);
  expect((await changes(page)).map(({ method, path }) => `${method} ${path}`)).toEqual(['DELETE /agents/drafts', 'DELETE /agents/drafts']);
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('Ctrl+N starts a new agent, skill or server on the screen you are on', async ({ page }) => {
  await open(page, '/agents', { seed: 'full' });
  await expectTitle(page, 'Agents');
  await page.keyboard.press('ControlOrMeta+n');
  await expectTitle(page, 'New agent');
  await goTo(page, 'Skills');
  await expectTitle(page, 'Skills');
  await page.keyboard.press('ControlOrMeta+n');
  await expectTitle(page, 'New skill');
  await goTo(page, 'Connectors');
  await expectTitle(page, 'Connectors');
  await page.keyboard.press('ControlOrMeta+n');
  await expect(page.getByRole('dialog', { name: 'Add MCP server' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expectTitle(page, 'Connectors');
});

test('keeps the fields editable when the model catalog or the attachments cannot be read', async ({ page }) => {
  await open(page, '/agents/contracts', { seed: 'full', behaviour: { failModels: true, failAttachments: true } });
  await expectTitle(page, 'Contract reviewer');
  await expect(alert(page)).toHaveCount(3);
  await expect(alert(page).filter({ hasText: 'Couldn’t load the model catalog.' })).toHaveCount(1);
  await expect(alert(page).filter({ hasText: 'Couldn’t load or change the attachments.' })).toHaveCount(2);
  await expect(page.getByRole('button', { name: /^Add a connector/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Add a skill' })).toBeDisabled();
  // The chosen model still shows, by its id, and the rest of the form works.
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toContainText('reasoner');
  await page.getByRole('textbox', { name: 'Description', exact: true }).fill('Checks supplier contracts');
  await save(page).click();
  await expect(toast(page, 'Saved.')).toBeVisible();
  // Nothing about attachments was written: they were never read.
  expect((await changes(page)).map(({ method, path }) => `${method} ${path}`)).toEqual(['PATCH /agents/contracts']);

  await behave(page, { failModels: false });
  await alert(page).filter({ hasText: 'model catalog' }).getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toContainText('Reasoning model');
  await expect(alert(page).filter({ hasText: 'model catalog' })).toHaveCount(0);
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('offers to reconnect an expired account from inside the agent', async ({ page }) => {
  await open(page, '/agents/contracts', { seed: 'full' });
  await expect(page.getByText('Your connection to Jira needs attention')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Jira.*Expired/ })).toBeVisible();
  await page.getByRole('button', { name: 'Reconnect Jira' }).click();
  await expect(toast(page, 'Connector authorized.')).toBeVisible();
  await expect(page.getByText('Your connection to Jira needs attention')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Jira.*Connected/ })).toBeVisible();
  expect(await openedExternally(page)).toEqual(['https://provider.example/authorize']);
  // Reconnecting is not an edit of the agent: the only thing written is the start of the sign-in.
  await expect(page.getByText('unsaved change')).toHaveCount(0);
  expect((await changes(page)).map(({ method, path }) => `${method} ${path}`)).toEqual(['POST /mcp-connectors/jira/oauth/start']);
});

test('creates a skill: the command is checked as it is typed, instructions can be previewed, the command is then fixed', async ({ page }) => {
  await open(page, '/skills/new', { seed: 'full' });
  await expectTitle(page, 'New skill');
  await expect(save(page)).toBeDisabled();
  const command = page.getByRole('textbox', { name: 'Command', exact: true });
  await command.fill('Bad Name');
  await expect(alert(page)).toContainText('Use 2–64 lowercase letters, numbers or hyphens, starting and ending with a letter or number.');
  await page.getByRole('textbox', { name: 'Display name' }).fill('Meeting notes');
  await page.getByRole('textbox', { name: 'Description', exact: true }).fill('Turn a meeting into notes');
  await expect(save(page)).toBeDisabled();
  await command.fill('meeting-notes');
  await expect(alert(page)).toHaveCount(0);
  await expect(save(page)).toBeEnabled();

  // The SKILL.md that will be written shows its front matter above the instructions.
  await expect(page.getByText('name: meeting-notes')).toBeVisible();
  await page.getByRole('textbox', { name: 'Instructions', exact: true }).fill('# Steps\n\n- Read the transcript\n- List the decisions');
  await page.getByRole('radio', { name: 'Preview' }).click();
  // A heading in the text sits under the page's own: a page has one h1.
  await expect(page.getByRole('heading', { level: 3, name: 'Steps' })).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: 'List the decisions' })).toBeVisible();
  await expectTitle(page, 'New skill');
  await page.getByRole('radio', { name: 'Edit' }).click();
  await page.getByRole('button', { name: 'Allowed tools' }).click();
  await page.getByRole('textbox', { name: 'Allowed tools', exact: true }).fill('read_summary, search_pages');
  await save(page).click();

  await expect(toast(page, 'Saved.')).toContainText('Meeting notes');
  await expectTitle(page, 'Meeting notes');
  await expect(page.getByRole('textbox', { name: 'Command', exact: true })).toHaveAttribute('readonly', '');
  await expect(rowOf(pane(page, 'Skills'), /Meeting notes/)).toBeVisible();
  const [created] = await changes(page);
  expect(created).toMatchObject({
    method: 'POST', path: '/skills',
    body: {
      name: 'meeting-notes', display_name: 'Meeting notes', description: 'Turn a meeting into notes', visibility: 'PERSONAL',
      instructions: '# Steps\n\n- Read the transcript\n- List the decisions', allowed_tools: ['read_summary', 'search_pages'],
    },
  });
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('edits a skill, previews it, and lists the agents that use it', async ({ page }) => {
  await open(page, '/skills/review', { seed: 'full' });
  await expectTitle(page, 'Review notes');
  await expect(page.getByRole('textbox', { name: 'Display name' })).toHaveValue('Review notes');
  await expect(page.getByRole('textbox', { name: 'Command', exact: true })).toHaveValue('review');
  await expect(page.getByRole('textbox', { name: 'Command', exact: true })).toHaveAttribute('readonly', '');
  await expect(page.getByRole('textbox', { name: 'Instructions', exact: true })).toHaveValue(/^# Review\n\nRead and summarize the notes\./);
  // Allowed tools start open when there are some.
  await expect(page.getByRole('textbox', { name: 'Allowed tools', exact: true })).toHaveValue('read_summary');
  await expect(page.getByText('allowed-tools: read_summary')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Used by' })).toContainText('My drafts');
  await expect(page.getByRole('list', { name: 'Used by' })).toContainText('Only me');
  await expect(page.getByRole('switch', { name: 'Hidden from members' })).toHaveCount(0);

  await page.getByRole('radio', { name: 'Preview' }).click();
  await expect(page.getByRole('heading', { level: 3, name: 'Review' })).toBeVisible();
  await expectTitle(page, 'Review notes');
  await page.getByRole('radio', { name: 'Edit' }).click();

  await behave(page, { failSave: true });
  await page.getByRole('textbox', { name: 'Instructions', exact: true }).fill('Read the notes twice.');
  await save(page).click();
  await expect(alert(page)).toContainText('Couldn’t save the change. Try again.');
  await behave(page, { failSave: false });
  await save(page).click();
  await expect(toast(page, 'Saved.')).toContainText('Review notes');
  await expect(alert(page)).toHaveCount(0);
  const patched = (await changes(page)).filter(({ method }) => method === 'PATCH');
  expect(patched.at(-1)).toMatchObject({ path: '/skills/review', body: { instructions: 'Read the notes twice.', allowed_tools: ['read_summary'] } });
  // The command is not sent again: it cannot change.
  expect(patched.at(-1)!.body).not.toHaveProperty('name');
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('shows a shared skill as read-only and starts a copy of it', async ({ page }) => {
  await open(page, '/skills/brand', { seed: 'full' });
  await expectTitle(page, 'Brand voice');
  await expect(page.getByText('Shared with you.')).toBeVisible();
  await expect(save(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'More actions' })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Display name' })).toHaveAttribute('readonly', '');
  await expect(page.getByRole('textbox', { name: 'Instructions', exact: true })).toHaveAttribute('readonly', '');
  await expect(page.getByRole('button', { name: 'Allowed tools' })).toHaveCount(0);
  await expect(page.getByText('No agent uses this yet.')).toBeVisible();

  await page.getByRole('button', { name: 'Duplicate to customize' }).click();
  await expectTitle(page, 'New skill');
  await expect(page.getByRole('textbox', { name: 'Display name' })).toHaveValue('Brand voice (copy)');
  await expect(page.getByRole('textbox', { name: 'Command', exact: true })).toHaveValue('brand-voice-copy');
  await expect(page.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Write the way the company writes');
  await expect(page.getByRole('textbox', { name: 'Instructions', exact: true })).toHaveValue('Write in short, direct sentences.');
  await save(page).click();
  await expect(toast(page, 'Saved.')).toContainText('Brand voice (copy)');
  await expectTitle(page, 'Brand voice (copy)');
  await expect(page.getByText('Shared with you.')).toHaveCount(0);
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('browses an imported package, downloads a file, and changes who may see the skill', async ({ page }) => {
  await open(page, '/skills/bundle', { seed: 'full' });
  await expectTitle(page, 'Contract bundle');
  const files = page.getByRole('list', { name: 'Package' });
  await expect(page.getByText('4 files · 40.7 KB')).toBeVisible();
  await expect(files.getByRole('listitem')).toHaveCount(4);
  await files.getByRole('button', { name: 'clauses/payment-terms.md', exact: true }).click();
  await expect(page.getByText('Net 30 unless agreed otherwise.')).toBeVisible();
  await files.getByRole('button', { name: 'checklist.json', exact: true }).click();
  await expect(page.getByText('"payment", "renewal", "liability"')).toBeVisible();
  await files.getByRole('button', { name: 'assets/template.docx', exact: true }).click();
  await expect(page.getByText('Preview is unavailable for this file type. Download it to open it.')).toBeVisible();
  await files.getByRole('button', { name: 'Download assets/template.docx' }).click();
  await expect.poll(() => openedExternally(page)).toEqual(['http://localhost:8333/agent-skills/bundle/assets/template.docx']);
  // Choosing the open file again closes its preview.
  await files.getByRole('button', { name: 'assets/template.docx', exact: true }).click();
  await expect(page.getByText('Preview is unavailable for this file type.')).toHaveCount(0);

  await expect(page.getByText('Group · Procurement — set when it was created.')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Used by' })).toContainText('Contract reviewer');
  await page.getByRole('switch', { name: 'Hidden from members' }).uncheck({ force: true });
  await save(page).click();
  await expect(toast(page, 'Saved.')).toBeVisible();
  const patched = (await changes(page)).filter(({ method }) => method === 'PATCH');
  expect(patched.at(-1)).toMatchObject({ path: '/skills/bundle', body: { hidden_from_members: false } });
  await expect(rowOf(pane(page, 'Skills'), /Contract bundle/).getByText('Hidden', { exact: true })).toHaveCount(0);

  // Copying an imported skill copies the written part only, and says so.
  await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
  await expect(toast(page, 'Copied the instructions. Files from the imported package aren’t copied.')).toBeVisible();
  await expectTitle(page, 'New skill');
  await expect(page.getByRole('textbox', { name: 'Command', exact: true })).toHaveValue('contract-bundle-copy');
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('asks before deleting a skill and says its package goes with it', async ({ page }) => {
  await open(page, '/skills/review', { seed: 'full' });
  await expectTitle(page, 'Review notes');
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete skill' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Delete “Review notes”?' });
  await expect(dialog).toContainText('along with its package files');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await changes(page)).toEqual([]);

  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete skill' }).click();
  await behave(page, { failDelete: true });
  await dialog.getByRole('button', { name: 'Delete skill' }).click();
  await expect(dialog).toContainText('Couldn’t save the change. Try again.');
  await behave(page, { failDelete: false });
  await dialog.getByRole('button', { name: 'Delete skill' }).click();
  await expect(dialog).toHaveCount(0);
  await expectTitle(page, 'Skills');
  await expect(rowsOf(pane(page, 'Skills'))).toHaveCount(2);
  await expect(rowOf(pane(page, 'Skills'), /Review notes/)).toHaveCount(0);
  expect((await changes(page)).map(({ method, path }) => `${method} ${path}`)).toEqual(['DELETE /skills/review', 'DELETE /skills/review']);
});

test('switches the new-skill form to an import when a ZIP is chosen, and back when it is taken away', async ({ page }) => {
  await open(page, '/skills/new', { seed: 'full' });
  await expectTitle(page, 'New skill');
  await expect(page.getByRole('textbox', { name: 'Command', exact: true })).toBeVisible();
  await page.locator('input[type=file]').setInputFiles({ name: 'bundle.zip', mimeType: 'application/zip', buffer: Buffer.from('fixture archive') });
  await expectTitle(page, 'Import skill');
  await expect(page.getByRole('textbox', { name: 'Display name' })).toHaveValue('bundle');
  await expect(page.getByRole('textbox', { name: 'Command', exact: true })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Instructions', exact: true })).toHaveCount(0);
  await expect(page.getByText('The command, description and instructions come from the SKILL.md inside the ZIP.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import ZIP' })).toBeEnabled();
  await page.locator('input[type=file]').setInputFiles([]);
  await expectTitle(page, 'New skill');
  await expect(page.getByRole('textbox', { name: 'Command', exact: true })).toBeVisible();
  await expect(save(page)).toBeDisabled();
});

/** The value beside a label in a list of facts. */
const fact = (page: Page, label: string) => page.getByRole('term').filter({ hasText: label }).locator('xpath=following-sibling::*[1]');

test('shows a server with its facts and tools, tests it, and disconnects the account', async ({ page }) => {
  await open(page, '/connectors/docs', { seed: 'full' });
  await expectTitle(page, 'Documentation server');
  await expect(page.getByText('Search and read the engineering handbook.')).toBeVisible();
  await expect(fact(page, 'Server URL')).toHaveText('https://docs.example/mcp');
  await expect(fact(page, 'ID')).toHaveText('docs');
  await expect(fact(page, 'Authentication')).toHaveText('Token or key — each person adds their own');
  await expect(fact(page, 'Your credential')).toContainText('••••k3f9 · connected');
  await expect(fact(page, 'Last checked')).toContainText('12 min ago');
  await expect(fact(page, 'Added by')).toContainText('You');
  await expect(fact(page, 'Used by')).toHaveText('Contract reviewer');
  await expect(page.getByText('8 tools · fetched 1 hour ago.', { exact: false })).toBeVisible();

  const tools = page.getByRole('table', { name: 'Tools' });
  await expect(tools.getByRole('row')).toHaveCount(7);
  await expect(tools.getByRole('cell', { name: 'search_pages' })).toBeVisible();
  await expect(tools.getByRole('cell', { name: 'export_page' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Show all 8' }).click();
  await expect(tools.getByRole('row')).toHaveCount(9);
  await expect(tools.getByRole('cell', { name: 'export_page' })).toBeVisible();
  await page.getByRole('button', { name: 'Show fewer' }).click();
  await expect(tools.getByRole('row')).toHaveCount(7);

  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(toast(page, 'Connection OK')).toContainText('8 tools found.');

  // A server that turns the token down: the test says so, the page offers to reconnect, the dialog explains.
  await behave(page, { test: 'rejected' });
  await page.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(toast(page, 'Connection failed')).toContainText('The server rejected the token');
  await expect(page.getByText('Your credential was rejected.')).toBeVisible();
  await expect(fact(page, 'Your credential')).toContainText('rejected');
  await page.getByRole('button', { name: 'Reconnect', exact: true }).last().click();
  const dialog = page.getByRole('dialog', { name: 'Connect Documentation server' });
  await dialog.getByLabel('Your token').fill('test-only-credential');
  await dialog.getByRole('button', { name: 'Connect and test' }).click();
  await expect(dialog.getByRole('alert').filter({ hasText: /\S/ })).toContainText('The server rejected the token');
  await behave(page, { test: 'ok' });
  await dialog.getByRole('button', { name: 'Connect and test' }).click();
  await expect(toast(page, 'Documentation server is connected.')).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Your credential was rejected.')).toHaveCount(0);
  const credential = (await requests(page)).filter(({ path }) => path === '/mcp-connectors/docs/credential');
  expect(credential.map(({ method, body }) => [method, body])).toEqual([['PUT', { secret: 'test-only-credential' }], ['PUT', { secret: 'test-only-credential' }]]);

  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(fact(page, 'Your credential')).toHaveText('Not connected');
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
  await expect(rowOf(pane(page, 'Connectors'), /Documentation server/)).toContainText('Not connected');
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('shows a built-in connector and a shared one without the controls it does not have', async ({ page }) => {
  await open(page, '/connectors/web', { seed: 'full' });
  await expectTitle(page, 'Web search');
  await expect(fact(page, 'Server URL')).toHaveCount(0);
  await expect(fact(page, 'Authentication')).toHaveText('None — no sign-in needed');
  await expect(page.getByRole('button', { name: 'More actions' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toHaveCount(0);
  await expect(page.getByRole('table', { name: 'Tools' }).getByRole('cell', { name: 'fetch_page' })).toBeVisible();

  await pane(page, 'Connectors').getByRole('link', { name: /Provider connector/ }).click();
  await expectTitle(page, 'Provider connector');
  await expect(fact(page, 'Used by')).toHaveText('No agent uses this yet.');
  await expect(page.getByRole('button', { name: 'More actions' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Test', exact: true })).toBeVisible();
});

test('reconnects an expired OAuth account, and tells what happened when the sign-in is denied', async ({ page }) => {
  await open(page, '/connectors/jira', { seed: 'full', behaviour: { oauth: 'denied' } });
  await expectTitle(page, 'Jira');
  const banner = page.getByText('Your credential was rejected.');
  await expect(banner).toBeVisible();
  await expect(page.getByText('Reconnect to restore access.', { exact: false })).toContainText('The last attempt, 2 hours ago, returned 401 Unauthorized.');
  await page.getByRole('button', { name: 'Reconnect', exact: true }).last().click();
  await expect(toast(page, 'The provider denied access.')).toBeVisible();
  await expect(banner).toBeVisible();

  await behave(page, { oauth: 'auto' });
  await page.getByRole('button', { name: 'Reconnect', exact: true }).first().click();
  await expect(toast(page, 'Connector authorized.')).toContainText('Jira');
  await expect(banner).toHaveCount(0);
  await expect(rowOf(pane(page, 'Connectors'), /Jira/)).toContainText('Connected');
  expect(await openedExternally(page)).toEqual(['https://provider.example/authorize', 'https://provider.example/authorize']);
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('waits for the browser in a dialog that can be hidden, restarted or cancelled', async ({ page }) => {
  await open(page, '/connectors/provider', { seed: 'full', behaviour: { oauth: 'wait' } });
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Waiting for your browser…' });
  await expect(dialog).toContainText('Finish signing in to Provider connector in the window that opened.');
  await expect(dialog).toContainText(/\d:\d\d left/);
  expect(await openedExternally(page)).toEqual(['https://provider.example/authorize']);

  // Closing the dialog keeps waiting: the page's button is busy, and pressing it brings the dialog back.
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(dialog).toBeVisible();

  await dialog.getByRole('button', { name: 'Open browser again' }).click();
  await expect.poll(() => openedExternally(page)).toHaveLength(2);
  await expect(dialog).toBeVisible();

  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(toast(page, 'Stopped waiting for the browser.')).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeEnabled();
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('adds a server: the address is tested first, what it reveals is suggested, and a failure is explained', async ({ page }) => {
  await open(page, '/connectors/new', { seed: 'full', behaviour: { probe: 'unreachable' } });
  const dialog = page.getByRole('dialog', { name: 'Add MCP server' });
  const url = dialog.getByRole('textbox', { name: 'Server URL' });
  const test_ = dialog.getByRole('button', { name: 'Test', exact: true });
  await expect(test_).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
  await url.fill('docs.example');
  await dialog.getByRole('textbox', { name: 'Name' }).click();
  await expect(alert(page)).toContainText('Enter a full address that starts with https://');
  await expect(test_).toBeDisabled();
  await url.fill('https://mcp.example/stream');
  await expect(alert(page)).toHaveCount(0);
  await test_.click();
  await expect(dialog.getByText('Couldn’t reach this server.')).toBeVisible();
  await expect(dialog.getByText('Connection refused')).toBeVisible();

  // A server that wants a sign-in before it lists its tools is still reachable.
  await behave(page, { probe: 'locked', suggest: 'oauth2' });
  await test_.click();
  await expect(dialog.getByText('Server reachable')).toBeVisible();
  await expect(dialog.getByText('It needs a sign-in before it lists its tools.', { exact: false })).toBeVisible();
  await expect(dialog.getByRole('radio', { name: 'OAuth' })).toBeChecked();

  await behave(page, { probe: 'ok', suggest: 'header' });
  await test_.click();
  await expect(dialog.getByText('1 tool found.', { exact: false })).toBeVisible();
  await expect(dialog.getByText('It needs a token or key, so you’ll add yours after saving.', { exact: false })).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue('Docs server');
  await expect(dialog.getByRole('textbox', { name: 'ID' })).toHaveValue('docs-server');
  await expect(dialog.getByRole('radio', { name: 'Token or key' })).toBeChecked();
  // Changing the address starts over: the old result no longer describes it.
  await url.fill('https://mcp.example/other');
  await expect(dialog.getByText('Server reachable')).toHaveCount(0);

  await dialog.getByRole('button', { name: 'Add and connect' }).click();
  const token = page.getByRole('dialog', { name: 'Connect Docs server' });
  await expect(token).toBeVisible();
  await token.getByRole('button', { name: 'Cancel' }).click();
  await expect(token).toHaveCount(0);
  await expectTitle(page, 'Docs server');
  await expect(fact(page, 'Your credential')).toHaveText('Not connected');
  const written = await changes(page);
  expect(written.filter(({ path }) => path === '/mcp-connectors/probe')).toHaveLength(3);
  expect(written.filter(({ path }) => path === '/mcp-connectors')).toEqual([expect.objectContaining({
    method: 'POST', body: expect.objectContaining({ name: 'Docs server', slug: 'docs-server', url: 'https://mcp.example/other', auth_type: 'header', visibility: 'PERSONAL' }),
  })]);
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('edits and deletes a server you manage', async ({ page }) => {
  await open(page, '/connectors/docs', { seed: 'full' });
  await expectTitle(page, 'Documentation server');
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit server' });
  await expect(dialog.getByRole('textbox', { name: 'Server URL' })).toHaveValue('https://docs.example/mcp');
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue('Documentation server');
  await expect(dialog.getByRole('textbox', { name: 'ID' })).toHaveCount(0);
  await expect(dialog.getByRole('radio', { name: 'Token or key' })).toBeChecked();
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Handbook server');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(toast(page, 'Saved.')).toContainText('Handbook server');
  await expect(dialog).toHaveCount(0);
  await expectTitle(page, 'Handbook server');
  await expect(rowOf(pane(page, 'Connectors'), /Handbook server/)).toBeVisible();

  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete connector' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete “Handbook server”?' });
  await expect(confirm).toContainText('along with the accounts people connected to it');
  await behave(page, { failDelete: true });
  await confirm.getByRole('button', { name: 'Delete connector' }).click();
  await expect(confirm).toContainText('Couldn’t save the change. Try again.');
  await behave(page, { failDelete: false });
  await confirm.getByRole('button', { name: 'Delete connector' }).click();
  await expect(confirm).toHaveCount(0);
  await expectTitle(page, 'Connectors');
  await expect(rowOf(pane(page, 'Connectors'), /Handbook server/)).toHaveCount(0);
  expect((await changes(page)).map(({ method, path }) => `${method} ${path}`)).toEqual([
    'PATCH /mcp-connectors/docs', 'DELETE /mcp-connectors/docs', 'DELETE /mcp-connectors/docs',
  ]);
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('shows an outline of the sections beside a wide agent editor and none in a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, '/agents/contracts', { seed: 'full' });
  const outline = page.getByRole('navigation', { name: 'Sections' });
  await expect(outline.getByRole('link')).toHaveText(['Identity', 'Model', 'Instructions', 'Connectors', 'Skills', 'Sharing']);
  await expect(outline.getByRole('link', { name: 'Identity' })).toHaveAttribute('aria-current', /.+/);
  await outline.getByRole('link', { name: 'Sharing' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Sharing' })).toBeInViewport();
  await expect(outline.getByRole('link', { name: 'Sharing' })).toHaveAttribute('aria-current', /.+/);
  // Following a section link must not leave the screen.
  await expectTitle(page, 'Contract reviewer');
  await page.setViewportSize({ width: 1100, height: 800 });
  await expect(outline).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 2, name: 'Sharing' })).toBeVisible();
});

test('shows every screen in Vietnamese', async ({ page }) => {
  await open(page, '/agents/contracts', { seed: 'full', locale: 'vi' });
  await expectTitle(page, 'Contract reviewer');
  await expect(pane(page, 'Tác tử')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Lưu', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Tên', exact: true })).toHaveValue('Contract reviewer');
  await expect(page.getByText('Mức độ suy luận', { exact: true }).first()).toBeVisible();
  await page.getByRole('textbox', { name: 'Mô tả', exact: true }).fill('Kiểm tra hợp đồng');
  await expect(page.getByText('1 thay đổi chưa lưu')).toBeVisible();
  await sidebar(page).getByRole('link', { name: 'Kỹ năng', exact: true }).click();
  await expectTitle(page, 'Kỹ năng');
  await pane(page, 'Kỹ năng').getByRole('link', { name: /Contract bundle/ }).click();
  await expectTitle(page, 'Contract bundle');
  await expect(page.getByText('4 tệp', { exact: false })).toBeVisible();
  await sidebar(page).getByRole('link', { name: 'Kết nối', exact: true }).click();
  await expectTitle(page, 'Kết nối');
  await pane(page, 'Kết nối').getByRole('link', { name: /Jira/ }).click();
  await expectTitle(page, 'Jira');
  await expect(page.getByText('Thông tin xác thực của bạn bị từ chối.')).toBeVisible();
  // A message that has no translation would show as its key.
  expect(await page.locator('body').innerText()).not.toMatch(/\b(ws|ws\.[a-z]+)\.[A-Za-z.]+\b/);
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('opens scoped documents, edits a chunk, and sends the selected page to the assistant', async ({ page }) => {
  await open(page, '/documents');
  await page.getByRole('combobox', { name: 'Visible to' }).click();
  await page.getByRole('option', { name: /Procurement/ }).click();
  await page.getByRole('searchbox', { name: 'Search documents' }).fill('Audit');
  await page.getByRole('row', { name: /Supplier audit/ }).click();
  await page.getByRole('tab', { name: /^Chunks/ }).click();
  await page.getByRole('button', { name: 'Edit chunk 1', exact: true }).click();
  await page.getByRole('textbox', { name: 'Edit chunk 1' }).fill('Reindexed passage');
  await page.getByRole('button', { name: /Save and re.index/ }).click();
  await expect(page.getByText('Reindexed passage')).toBeVisible();
  await page.getByRole('tab', { name: /^Pages/ }).click();
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(page.getByText('2 of 2')).toBeVisible();
  await page.getByRole('button', { name: 'Ask assistant' }).click();
  await page.getByRole('combobox', { name: 'Message kAI' }).fill('Summarize this page');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Answer using the selected page')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Sources' }).getByRole('button', { name: /^Source 1/ })).toBeVisible();
  await expect(page.getByText('Cited page')).toBeVisible();
  await page.evaluate(() => { location.hash = '/documents/restricted'; });
  await expect(alert(page)).toContainText('This document or its content is unavailable.');
});

test('tracks document indexing through the confirmed upload ID', async ({ page }) => {
  await open(page, '/documents/upload');
  const dialog = page.getByRole('dialog', { name: 'Upload documents' });
  await dialog.locator('input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Fixture notes') });
  await dialog.getByRole('button', { name: 'Upload', exact: true }).click();
  const progress = page.getByRole('dialog', { name: /Uploading 1 file|1 file uploaded/ });
  await expect(progress.getByText('Upload received.', { exact: false })).toBeAttached();
  await expect(progress.getByText('Indexing', { exact: true })).toBeVisible();
  await expect(progress.getByText('Ready', { exact: true })).toBeVisible({ timeout: 10_000 });
  await progress.getByRole('link', { name: 'Open notes.txt' }).click();
  await expect(page.getByRole('heading', { name: 'New notes' })).toBeVisible();
});

/** The colour a key cap draws, as [red, green, blue, alpha] from its computed background and text. */
async function capColours(cap: Locator) {
  return cap.evaluate((element) => {
    const probe = document.createElement('canvas').getContext('2d')!;
    const rgba = (colour: string) => {
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = colour;
      probe.fillRect(0, 0, 1, 1);
      return [...probe.getImageData(0, 0, 1, 1).data];
    };
    const style = getComputedStyle(element);
    return { background: rgba(style.backgroundColor), text: rgba(style.color) };
  });
}

for (const scheme of ['light', 'dark'] as const) {
  test(`in ${scheme} mode, the key caps in a primary button are ${scheme === 'light' ? 'white with dark labels' : 'dark with light labels, like the sidebar\'s'}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page, '/agents');
    const button = pane(page, 'Agents').getByRole('link', { name: 'New agent' });
    await expect(button).toBeVisible();
    const cap = await capColours(button.locator('kbd').first());
    const brightness = ([red, green, blue]: number[]) => (red + green + blue) / 3;
    // Solid, so the cobalt does not show through.
    expect(cap.background[3]).toBe(255);
    if (scheme === 'light') {
      expect(brightness(cap.background)).toBeGreaterThan(240);
      expect(brightness(cap.text)).toBeLessThan(40);
    } else {
      expect(brightness(cap.background)).toBeLessThan(64);
      expect(brightness(cap.text)).toBeGreaterThan(240);
    }
    // The button's own label stays white in both.
    expect(await button.evaluate((element) => getComputedStyle(element).color)).toBe('rgb(255, 255, 255)');
  });
}

test('a list pane\'s header and the page header beside it are one band: same height, same centre line, 24 px in', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, '/agents');
  const list = pane(page, 'Agents');
  const paneTitle = list.getByRole('heading', { level: 2, name: 'Agents' });
  await expect(paneTitle).toBeVisible();
  await settled(page);

  const check = async () => {
    const [listBox, titleBox, pageTitle] = await Promise.all([list.boundingBox(), paneTitle.boundingBox(), heading(page).boundingBox()]);
    const centre = (box: { y: number; height: number }) => box.y + box.height / 2;
    expect(Math.abs(centre(titleBox!) - centre(pageTitle!))).toBeLessThan(1);
    expect(Math.round(titleBox!.x - listBox!.x)).toBe(24);
    expect(Math.round(pageTitle!.x - (listBox!.x + listBox!.width))).toBe(24);
    // Both headers end on the same line: their dividers meet.
    const bottoms = await page.locator('.astryx-layout-header').evaluateAll((headers) => headers.map((header) => Math.round(header.getBoundingClientRect().bottom)));
    expect(bottoms.length).toBeGreaterThanOrEqual(2);
    expect(new Set(bottoms).size).toBe(1);
  };
  await check();

  // With an agent open, the detail has no breadcrumb (the pane beside it already says "Agents"), so it keeps the height;
  // and its actions keep their whole labels while the title shortens.
  await list.getByRole('link', { name: /Shared reviewer/ }).first().click();
  await expect(heading(page)).toHaveText('Shared reviewer');
  await settled(page);
  await check();
  for (const name of ['Duplicate to customize', 'Start a chat']) {
    const action = page.getByRole('button', { name }).or(page.getByRole('link', { name })).first();
    expect(await action.evaluate((element) => [...element.querySelectorAll('span')].every((span) => span.scrollWidth <= span.clientWidth))).toBe(true);
  }
});

test('Sheets shows a glowing status dot and bold label when connected and disconnected', async ({ page }) => {
  await open(page, '/connectors/sheets', { sheets: true });
  async function status(label: string, tone: string) {
    const row = page.getByRole('status').filter({ hasText: label });
    await expect(row.getByText(label, { exact: true })).toHaveCSS('font-weight', '700');
    const glow = row.locator('[aria-hidden="true"]').first();
    await expect(glow).toHaveCSS('filter', /drop-shadow/);
    expect(await glow.evaluate((el, color) => (el as HTMLElement).style.filter.includes(color), tone)).toBe(true);
  }
  await status('Connected', 'success');
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm disconnect' }).click();
  await status('Disconnected', 'error');
});

test('marketplace installs a hosted app and requires explicit tool selection', async ({ page }) => {
  const logo = 'https://logos.composio.dev/api/github';
  await page.route(logo, (route) => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="16"/></svg>',
  }));
  await open(page, '/connectors', { seed: 'full' });
  await page.getByRole('link', { name: 'Marketplace' }).click();
  await expect(page.locator(`img[src="${logo}"]`)).toBeVisible();
  await page.getByRole('textbox', { name: 'Search apps' }).fill('github');
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByText('Read issue', { exact: true })).toBeVisible();
  await expect(page.getByText('No agents enabled')).toHaveCount(2);
  const installedLogo = pane(page, 'Connectors').locator(`img[src="${logo}"]`);
  await expect(installedLogo).toHaveCount(0);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect.poll(() => openedExternally(page)).toContain('https://connect.composio.dev/link/test');
  await page.getByRole('button', { name: 'Check connection' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Connected' })).toBeVisible();
  await expect(page).toHaveURL(/connectors\/marketplace/);
  await page.keyboard.press('Escape');
  await expect(installedLogo).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Search apps' })).toHaveValue('github');
  await goTo(page, 'Agents');
  await page.getByRole('link', { name: 'New agent' }).click();
  await page.getByRole('button', { name: /^Add a connector/ }).click();
  await page.getByRole('menuitem', { name: /GitHub/ }).click();
  await expect(page.getByRole('radio', { name: /^All tools/ })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'DELETE_ISSUE' })).not.toBeChecked();
  await page.getByRole('checkbox', { name: 'GET_ISSUE' }).check({ force: true });
  await expect(page.getByRole('checkbox', { name: 'GET_ISSUE' })).toBeChecked();
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('marketplace keeps the app identifiable when the logo is unavailable', async ({ page }) => {
  await page.route('https://logos.composio.dev/**', (route) => route.abort());
  await open(page, '/connectors/marketplace');
  await expect(page.getByText('GitHub', { exact: true })).toBeVisible();
  // Astryx renders initials as CSS-generated content.
  const row = page.getByRole('listitem').filter({ hasText: 'GitHub' });
  await expect.poll(() => row.locator('*').evaluateAll((nodes) => nodes.some((node) =>
    ['::before', '::after'].some((pseudo) => getComputedStyle(node, pseudo).content.includes('"G"')),
  ))).toBe(true);
  await expect(page.getByRole('button', { name: 'Preview' })).toBeEnabled();
});

test('marketplace shows the installed tool grants per agent', async ({ page }) => {
  await open(page, '/connectors/marketplace', { seed: 'full', marketInstalled: true });
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'GET_ISSUE' })).toContainText('Enabled for Research assistant');
  await expect(page.getByRole('listitem').filter({ hasText: 'DELETE_ISSUE' })).toContainText('No agents enabled');
  await expect(page.getByRole('button', { name: 'Check connection' })).toBeVisible();
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('marketplace adds a public app without opening sign-in', async ({ page }) => {
  await open(page, '/connectors/marketplace', { marketPublic: true });
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByText('No sign-in required')).toBeVisible();
  await page.getByRole('button', { name: 'Add app' }).click();
  await expect(page.getByRole('button', { name: 'Add app' })).toHaveCount(0);
  await expect(page.getByText('Daily forecast')).toBeVisible();
  expect(await openedExternally(page)).toEqual([]);
  expect(await unexpectedRequests(page)).toEqual([]);
});

test('marketplace animates connector placeholders until the catalog arrives', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await open(page, '/connectors/marketplace', { behaviour: { holdLists: true } });
  const loading = page.getByRole('status', { name: 'Loading…' });
  await expect(loading).toHaveCount(2);
  for (const area of await loading.all()) {
    await expect(area.locator('li')).toHaveCount(6);
    await expect(area).toHaveCSS('animation-name', 'resolve-in-place');
    const pulse = area.locator('.astryx-skeleton').first();
    expect(await pulse.evaluate((node) => {
      const style = getComputedStyle(node);
      return parseFloat(style.animationDuration) * 1000 === parseFloat(style.getPropertyValue('--duration-slow-min'));
    })).toBe(true);
    expect(await area.locator('li').evaluateAll((rows) => rows.some((row) =>
      row.getAnimations().some((animation) => animation.id === 'entrance')))).toBe(false);
    await expect.poll(() => area.evaluate((node) => node.getAnimations({ subtree: true })
      .some((animation) => animation.effect?.getTiming().iterations === Infinity))).toBe(true);
  }
  await expect(page.getByRole('button', { name: 'Preview' })).toHaveCount(0);
  await release(page);
  await expect(page.getByRole('button', { name: 'Preview' })).toBeVisible();
  await expect(loading).toHaveCount(0);
});

test('marketplace tool placeholders respect reduced motion and give way to the tools', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, '/connectors/marketplace', { behaviour: { holdDetail: true } });
  await page.getByRole('button', { name: 'Preview' }).click();
  const loading = page.getByRole('status', { name: 'Loading…' });
  await expect(loading.locator('li')).toHaveCount(6);
  await expect(loading).toHaveCSS('animation-name', 'none');
  expect(await loading.evaluate((node) => node.getAnimations({ subtree: true })
    .some((animation) => animation.effect?.getTiming().iterations === Infinity))).toBe(false);
  await release(page);
  await expect(page.getByText('Read issue', { exact: true })).toBeVisible();
  await expect(loading).toHaveCount(0);
});

test('marketplace keeps results in place while refining a search', async ({ page }) => {
  await open(page, '/connectors/marketplace');
  const preview = page.getByRole('button', { name: 'Preview' });
  await expect(preview).toBeVisible();
  await behave(page, { holdLists: true });
  const search = page.getByRole('textbox', { name: 'Search apps' });
  await search.fill('github');
  await expect(search).toHaveAttribute('aria-busy', 'true');
  await expect(preview).toBeVisible();
  await expect(page.locator('.astryx-skeleton')).toHaveCount(0);
  await expect(search).toBeFocused();
  await release(page);
  await expect(search).not.toHaveAttribute('aria-busy', 'true');
  await expect(preview).toBeEnabled();
});

test('marketplace centers the preview and scrolls tools independently of its controls', async ({ page }) => {
  await open(page, '/connectors/marketplace', { marketManyTools: true });
  const preview = page.getByRole('button', { name: 'Preview' });
  await preview.click();
  const dialog = page.getByRole('dialog', { name: 'GitHub' });
  const tools = dialog.getByRole('region', { name: 'Tools' });
  await expect(tools).toBeVisible();
  await expect.poll(() => dialog.evaluate((node) => node.getAnimations({ subtree: true })
    .filter((animation) => animation.effect?.getTiming().iterations !== Infinity && animation.playState === 'running').length)).toBe(0);
  const connect = dialog.getByRole('button', { name: 'Connect', exact: true });
  const close = dialog.getByRole('button', { name: 'Close' });
  await expect(close).toBeVisible();
  await expect(connect).toBeInViewport();
  expect(await connect.evaluate((button) => [button, ...button.querySelectorAll("*")].every((part) => part.scrollWidth <= part.clientWidth + 1))).toBe(true);
  const box = (await dialog.boundingBox())!;
  expect(Math.abs(box.x + box.width / 2 - page.viewportSize()!.width / 2)).toBeLessThan(2);
  expect(Math.abs(box.y + box.height / 2 - page.viewportSize()!.height / 2)).toBeLessThan(2);
  const before = await connect.boundingBox();
  await tools.evaluate((node) => { node.scrollTop = node.scrollHeight; });
  await expect.poll(() => tools.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  expect(await connect.boundingBox()).toEqual(before);
  await dialog.getByRole('button', { name: 'Show more tools' }).click();
  await dialog.getByRole('searchbox').fill('ACTION_24');
  await expect(dialog.getByText('Repository action 24')).toBeVisible();
  await close.click();
  await expect(dialog).toHaveCount(0);
  await expect(preview).toBeFocused();
});

test('marketplace wraps long tool names and saves all current tools across filters', async ({ page }) => {
  await open(page, '/agents/pilot', { seed: 'full', marketInstalled: true, marketManyTools: true });
  await page.getByRole('button', { name: /^Add a connector/ }).click();
  await page.getByRole('menuitem', { name: /GitHub/ }).click();
  const all = page.getByRole('checkbox', { name: 'Select all current tools (10)' });
  await expect(all).not.toBeChecked();
  const names = Array.from({ length: 8 }, (_, i) => `FETCH_MESSAGE_BY_MESSAGE_ID_WITH_ATTACHMENTS_${i}`);
  const label = page.getByText(names[0], { exact: true });
  await expect(label).toBeVisible();
  expect(await label.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects().length;
  })).toBeGreaterThan(1);
  const filter = page.getByRole('textbox', { name: 'Filter tools by name' });
  await filter.fill('GET_ISSUE');
  await all.check({ force: true });
  await filter.clear();
  const remove = page.getByRole('checkbox', { name: 'DELETE_ISSUE' });
  await expect(remove).toBeChecked();
  await remove.uncheck({ force: true });
  await expect(all).toBeChecked({ indeterminate: true });
  await all.check({ force: true });
  await all.uncheck({ force: true });
  await expect(page.getByRole('checkbox', { name: 'GET_ISSUE' })).not.toBeChecked();
  await filter.fill('GET_ISSUE');
  await all.check({ force: true });
  await save(page).click();
  await expect(toast(page, 'Saved.')).toBeVisible();
  expect(await changes(page)).toContainEqual({ method: 'PUT', path: '/agents/pilot/connectors/market-test',
    body: { enabled_tools: [...names, 'GET_ISSUE', 'DELETE_ISSUE'] } });
});
