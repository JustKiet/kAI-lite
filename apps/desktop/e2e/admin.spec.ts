import { expect, test, type Locator, type Page } from '@playwright/test';
import { adminFixture, flip, received, setServerRole, syncs, unexpected, type AdminFixtureOptions } from './admin-fixture';

// A wide window (the pane, the sidebar and a table side by side) and a fixed zone, so the dates in the tables are fixed.
test.use({ viewport: { width: 1440, height: 900 }, locale: 'en-US', timezoneId: 'UTC' });

async function open(page: Page, hash: string, options: AdminFixtureOptions = {}) {
  await adminFixture(page, options);
  await page.goto(`/#${hash}`);
  await page.getByRole('button', { name: 'Sign in with your browser' }).click();
}

// Whatever a test does, Admin must not ask for anything the services don't have, and must not log errors or warnings.
const problems = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => {
  const list: string[] = [];
  problems.set(page, list);
  page.on('console', (message) => {
    // Headless Chromium says this about its own copying of the sign-in screen's WebGL canvas.
    if (/GL Driver Message .*GPU stall due to ReadPixels/.test(message.text())) return;
    if (['error', 'warning'].includes(message.type())) list.push(`${message.type()}: ${message.text()}`);
  });
  page.on('pageerror', (error) => list.push(`pageerror: ${error.message}`));
});
test.afterEach(async ({ page }) => {
  expect(await unexpected(page), 'requests the fixture does not know').toEqual([]);
  expect(problems.get(page), 'errors and warnings in the console').toEqual([]);
});

const pane = (page: Page) => page.getByRole('navigation', { name: 'Organization and groups' });
const paneLink = (page: Page, name: string) => pane(page).getByRole('link', { name: new RegExp(`^${name}\\s*\\d*$`) });
/** A pane entry with its count: the link carries the name, and the count is beside it in the same list item. */
const paneItem = (page: Page, name: string) => pane(page).getByRole('listitem').filter({ has: page.getByRole('link', { name: new RegExp(`^${name}$`) }) });
const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });
const tab = (page: Page, name: string) => page.getByRole('tab', { name: new RegExp(`^${name}\\s*\\d*$`) });
const counted = (name: string, count: number) => new RegExp(`^${name}\\s*${count}$`);
const table = (page: Page, name: string) => page.getByRole('table', { name });
const row = (within: Locator, name: string | RegExp) => within.getByRole('row', { name });
const dialog = (page: Page) => page.getByRole('dialog');
/** A message inside a dialog. Astryx repeats it in a live region for screen readers, so the visible one is the first match. */
const said = (within: Locator, text: string | RegExp) => within.getByText(text).first();
const confirm = (page: Page) => page.getByRole('alertdialog');
/** A toast: Astryx's viewport wraps each one in an element marked `data-toast-id`; the text is also copied into a hidden live region. */
const toast = (page: Page, text: string | RegExp) => page.locator('[data-toast-id]').filter({ hasText: text });
const adminLink = (page: Page) => page.getByRole('link', { name: 'Admin', exact: true });
const tick = (box: Locator, on = true) => on ? box.check() : box.uncheck();
const sections = ['Members', 'Groups', 'Knowledge', 'Agents', 'Skills', 'Connectors', 'Settings'];

/** The body of the most recent request, once the service has received one. */
async function sentBody(page: Page, method: string, path: string | RegExp) {
  await expect.poll(async () => (await received(page, method, path)).length, { message: `${method} ${path}` }).toBeGreaterThan(0);
  return (await received(page, method, path)).at(-1)!.body;
}

/** Opens a role menu in a table row and chooses an option. */
async function chooseRole(page: Page, within: Locator, person: string, role: RegExp) {
  await within.getByRole('combobox', { name: new RegExp(`Role of ${person}`) }).click();
  await page.getByRole('option', { name: role }).click();
}

test.describe('who sees what', () => {
  test('an organization admin sees the organization, every group and every tab', async ({ page }) => {
    await open(page, '/admin');
    await expect(page).toHaveURL(/#\/admin\/org\/members$/);

    // Admin is in the sidebar footer, and it is the current section.
    await expect(adminLink(page)).toHaveAttribute('aria-current', 'page');
    await expect(heading(page, 'Northwind')).toBeVisible();
    await expect(page.getByText('Everyone in the organization')).toBeVisible();

    // The pane: the organization, then each group with its sub-group beneath it.
    await expect(pane(page).getByText('Organization', { exact: true })).toBeVisible();
    await expect(paneLink(page, 'Northwind')).toHaveAttribute('aria-current', 'true');
    for (const name of ['Engineering', 'Finance', 'Procurement', 'Operations']) await expect(paneLink(page, name)).toBeVisible();
    await expect(pane(page).getByRole('button', { name: 'New group' })).toBeVisible();

    // Every tab an organization has, with what each counts.
    for (const name of sections) await expect(tab(page, name)).toBeVisible();
    await expect(tab(page, 'Members')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tab', { name: counted('Groups', 4) })).toBeVisible();
    await expect(page.getByRole('tab', { name: counted('Members', 12) })).toBeVisible();

    // Pending invitations, with where they came from.
    await expect(page.getByRole('heading', { name: 'Invited · 2' })).toBeVisible();
    const invited = table(page, 'Pending invitations');
    await expect(row(invited, /anna\.ho@/)).toContainText('Finance, Procurement');
    await expect(row(invited, /anna\.ho@/)).toContainText('Member');
    // The date, with who invited on its own line below it.
    await expect(row(invited, /anna\.ho@/)).toContainText('08/10/2026');
    await expect(row(invited, /anna\.ho@/)).toContainText('Linh Pham');
    await expect(row(invited, /tom\.ly@/)).toContainText('Organization admin');

    // Members, ten to a page; your own role can't be changed here.
    await expect(page.getByRole('heading', { name: 'Members · 12' })).toBeVisible();
    const members = table(page, 'Members');
    await expect(members.getByRole('row')).toHaveCount(11);
    await expect(page.getByText('1–10 of 12')).toBeVisible();
    await expect(row(members, /Linh Pham/)).toContainText('You');
    await expect(row(members, /Linh Pham/)).toContainText('Can’t change own role');
    await expect(row(members, /Linh Pham/).getByRole('button', { name: /^Remove / })).toHaveCount(0);
    await expect(row(members, /Chi Vo/)).toContainText('Finance, Operations');
    await expect(row(members, /Bao Le/).getByRole('combobox', { name: /Role of Bao Le/ })).toContainText('Member');
    await page.getByRole('button', { name: 'Next page' }).click();
    await expect(page.getByText('11–12 of 12')).toBeVisible();
    await expect(row(members, /Nam Dang/)).toBeVisible();
    await expect(row(members, /Oanh Vu/)).toBeVisible();

    // Removed accounts are hidden until asked for.
    await expect(row(members, /Phuc Ly/)).toHaveCount(0);
    await expect(page.getByRole('checkbox', { name: 'Show removed (2)' })).not.toBeChecked();

    // Identity was asked for the removed members too: only an organization admin may.
    expect((await received(page, 'GET', '/org/members')).some((request) => request.query.include_deactivated === 'true')).toBe(true);
  });

  test('a group admin sees only the groups they administer, and no organization', async ({ page }) => {
    await open(page, '/admin/org/members', { role: 'group-admin' });
    // The organization isn't theirs to open: they land on the group they administer.
    await expect(page).toHaveURL(/#\/admin\/groups\/finance\/members$/);
    await expect(adminLink(page)).toBeVisible();
    await expect(heading(page, 'Finance')).toBeVisible();
    await expect(page.getByText('Accounts payable, budgets and audits')).toBeVisible();

    await expect(pane(page).getByText('Organization', { exact: true })).toHaveCount(0);
    await expect(paneLink(page, 'Northwind')).toHaveCount(0);
    await expect(paneLink(page, 'Finance')).toHaveAttribute('aria-current', 'true');
    await expect(paneLink(page, 'Procurement')).toHaveCount(0);
    await expect(pane(page).getByRole('button', { name: 'New group' })).toHaveCount(0);

    // A group has no Groups tab.
    for (const name of sections.filter((item) => item !== 'Groups')) await expect(tab(page, name)).toBeVisible();
    await expect(tab(page, 'Groups')).toHaveCount(0);

    // Their own row is plain text; everyone else's role can change.
    const members = table(page, 'Members of Finance');
    await expect(row(members, /Linh Pham/)).toContainText('You');
    await expect(row(members, /Linh Pham/).getByRole('combobox', { name: /Role of/ })).toHaveCount(0);
    await expect(row(members, /Linh Pham/)).toContainText('Group admin');
    await expect(row(members, /Bao Le/).getByRole('combobox', { name: /Role of Bao Le/ })).toContainText('Group admin');
    await expect(row(members, /Chi Vo/)).toContainText('From sign-in');
    await expect(row(members, /An Tran/)).toContainText('Added by an admin');

    // The organization's own people and invitations are not asked for.
    expect(await received(page, 'GET', '/org/invitations')).toHaveLength(0);
    expect((await received(page, 'GET', '/org/members')).every((request) => request.query.include_deactivated !== 'true')).toBe(true);

    // What they share is theirs to manage; nothing of the organization's is listed.
    await tab(page, 'Agents').click();
    await expect(page.getByRole('link', { name: 'Ledger helper' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Research assistant' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'My scratchpad' })).toHaveCount(0);

    // Only organization admins add sub-groups or delete a group, and the page says so.
    await tab(page, 'Settings').click();
    await expect(page.getByRole('button', { name: 'Add sub-group' })).toBeDisabled();
    await expect(page.getByText('Only organization admins can add sub-groups.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Delete group…' })).toBeDisabled();
    await expect(page.getByText('Only organization admins can delete the group.', { exact: true })).toBeVisible();
  });

  test('a member gets no Admin and is sent back to Chat', async ({ page }) => {
    await open(page, '/admin/org/members', { role: 'member' });
    await expect(page).toHaveURL(/#\/chat/);
    await expect(page.getByRole('link', { name: 'Agents', exact: true })).toBeVisible();
    await expect(adminLink(page)).toHaveCount(0);
    // Nothing of Admin was loaded for them.
    expect(await received(page, undefined, /^\/org(\/|$)/)).toHaveLength(0);
  });

  test('a role changed elsewhere is noticed when Identity refuses, and Admin goes away', async ({ page }) => {
    await open(page, '/admin/org/members');
    await expect(page.getByRole('heading', { name: 'Members · 12' })).toBeVisible();
    const before = await syncs(page);

    // Another administrator made this person a member. The window still thinks otherwise, so Admin is still on offer.
    await setServerRole(page, 'member');
    await page.getByRole('button', { name: 'Invite people' }).click();
    await dialog(page).getByRole('textbox', { name: 'Email' }).fill('late@northwind.example');
    await dialog(page).getByRole('button', { name: 'Invite', exact: true }).click();

    await expect(page).toHaveURL(/#\/chat/);
    await expect(adminLink(page)).toHaveCount(0);
    expect(await syncs(page)).toBeGreaterThan(before);
  });

  test('a role changed before the window was opened shows a banner that checks access', async ({ page }) => {
    // Signed in as an organization admin, but the server already says member: the first read of removed members is refused.
    await open(page, '/admin/org/members', { changedTo: 'member' });
    await expect(page.getByText('Your access has changed')).toBeVisible();
    await expect(adminLink(page)).toBeVisible();

    const before = await syncs(page);
    await page.getByRole('button', { name: 'Check my access' }).click();
    await expect(page).toHaveURL(/#\/chat/);
    await expect(adminLink(page)).toHaveCount(0);
    expect(await syncs(page)).toBeGreaterThan(before);
  });

  test('shows what failed and loads again on retry', async ({ page }) => {
    await open(page, '/admin/org/members', { failReads: true });
    await expect(page.getByRole('heading', { name: 'Couldn’t load this.' })).toBeVisible();
    await page.evaluate(() => { (window as unknown as { __admin: { failReads: boolean } }).__admin.failReads = false; });
    await page.getByRole('button', { name: 'Try again' }).first().click();
    await expect(page.getByRole('heading', { name: 'Members · 12' })).toBeVisible();
  });

  test('speaks Vietnamese when the profile does', async ({ page }) => {
    await open(page, '/admin/org/members', { locale: 'vi' });
    await expect(page.getByRole('tab', { name: /^Thành viên/ })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Quản trị', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('heading', { name: 'Đã mời · 2' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Mời mọi người' })).toBeVisible();
    // Every message exists in both languages: a missing one would show its key.
    await expect(page.locator('body')).not.toContainText(/\bad\.[a-z]+\.?[a-zA-Z.]*\b/);
  });
});

test.describe('people and invitations', () => {
  test('invites someone with a role and groups, then revokes the invitation', async ({ page }) => {
    await open(page, '/admin/org/members');
    await page.getByRole('button', { name: 'Invite people' }).click();
    const invite = dialog(page);
    await expect(invite.getByRole('heading', { name: 'Invite someone' })).toBeVisible();

    // The sign-in account isn't something the app can make: the switch says so and stays off.
    const account = invite.getByRole('switch', { name: /Create their sign-in account/ });
    await expect(account).toBeDisabled();
    await expect(account).not.toBeChecked();
    await expect(invite.getByText(/Invite the email address they use to sign in/)).toBeVisible();

    // Someone who is already here, or already invited, is refused before asking.
    const email = invite.getByRole('textbox', { name: 'Email' });
    await email.fill('bao@northwind.example');
    await email.press('Tab');
    await expect(said(invite, 'bao@northwind.example is already a member.')).toBeVisible();
    await email.fill('anna.ho@northwind.example');
    await email.press('Tab');
    await expect(said(invite, 'anna.ho@northwind.example already has a pending invitation.')).toBeVisible();
    await invite.getByRole('button', { name: 'Invite', exact: true }).click();
    expect(await received(page, 'POST', '/org/invitations')).toHaveLength(0);
    await email.fill('nobody');
    await email.press('Tab');
    await expect(said(invite, 'Enter a full email address, like name@company.com.')).toBeVisible();

    await email.fill('new.person@northwind.example');
    await expect(invite.getByText(/already|Enter a full/)).toHaveCount(0);
    await tick(invite.getByRole('checkbox', { name: 'Finance', exact: true }));
    await tick(invite.getByRole('checkbox', { name: 'Finance › Procurement' }));
    await tick(invite.getByRole('checkbox', { name: 'Finance › Procurement' }), false);
    await invite.getByRole('button', { name: 'Invite', exact: true }).click();

    // The request says who, what role and which groups, and never asks Identity to make an account.
    expect(await sentBody(page, 'POST', '/org/invitations')).toEqual({
      email: 'new.person@northwind.example', role: 'MEMBER', group_ids: ['finance'],
    });
    await expect(dialog(page)).toHaveCount(0);
    await expect(toast(page, 'Invited new.person@northwind.example')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Invited · 3' })).toBeVisible();
    const invited = table(page, 'Pending invitations');
    await expect(row(invited, /new\.person@/)).toContainText('Finance');
    await expect(row(invited, /new\.person@/)).toContainText('Linh Pham');

    // Revoking asks first, and cancelling changes nothing.
    await row(invited, /new\.person@/).getByRole('button', { name: /^Revoke the invitation for/ }).click();
    await expect(confirm(page).getByRole('heading', { name: 'Revoke the invitation for new.person@northwind.example?' })).toBeVisible();
    await confirm(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm(page)).toHaveCount(0);
    expect(await received(page, 'DELETE')).toHaveLength(0);

    await row(invited, /new\.person@/).getByRole('button', { name: /^Revoke the invitation for/ }).click();
    await confirm(page).getByRole('button', { name: 'Revoke invitation' }).click();
    await expect.poll(async () => (await received(page, 'DELETE', /^\/org\/invitations\/inv-/)).length).toBe(1);
    await expect(toast(page, 'Revoked the invitation for new.person@northwind.example')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Invited · 2' })).toBeVisible();
    await expect(row(invited, /new\.person@/)).toHaveCount(0);
  });

  test('invites an organization admin', async ({ page }) => {
    await open(page, '/admin/org/members');
    await page.getByRole('button', { name: 'Invite people' }).click();
    const invite = dialog(page);
    await invite.getByRole('textbox', { name: 'Email' }).fill('Boss@Northwind.example');
    await invite.getByRole('combobox', { name: /Role/ }).click();
    await page.getByRole('option', { name: 'Organization admin' }).click();
    await invite.getByRole('button', { name: 'Invite', exact: true }).click();
    expect(await sentBody(page, 'POST', '/org/invitations')).toEqual({ email: 'Boss@Northwind.example', role: 'ORG_ADMIN', group_ids: [] });
    await expect(page.getByRole('heading', { name: 'Invited · 3' })).toBeVisible();
    await expect(row(table(page, 'Pending invitations'), /boss@northwind\.example/)).toContainText('Organization admin');
  });

  test('changes a member’s role after confirming, and can change it back', async ({ page }) => {
    await open(page, '/admin/org/members');
    const members = table(page, 'Members');

    await chooseRole(page, row(members, /Bao Le/), 'Bao Le', /^Organization admin/);
    await expect(confirm(page).getByRole('heading', { name: 'Make Bao Le an organization admin?' })).toBeVisible();
    await expect(confirm(page)).toContainText('They’ll be able to manage members, groups and everything shared with Northwind.');
    // Nothing is sent until they confirm.
    expect(await received(page, 'PATCH')).toHaveLength(0);
    await confirm(page).getByRole('button', { name: 'Make admin' }).click();

    expect(await sentBody(page, 'PATCH', '/org/members/bao')).toEqual({ role: 'ORG_ADMIN' });
    await expect(toast(page, 'Bao Le is now an organization admin')).toBeVisible();
    await expect(row(members, /Bao Le/).getByRole('combobox', { name: /Role of Bao Le/ })).toContainText('Organization admin');

    await chooseRole(page, row(members, /Bao Le/), 'Bao Le', /^Member/);
    await expect(confirm(page).getByRole('heading', { name: 'Change Bao Le to member?' })).toBeVisible();
    await expect(confirm(page)).toContainText('They stay in the groups they’re in.');
    await confirm(page).getByRole('button', { name: 'Change to member' }).click();
    expect(await sentBody(page, 'PATCH', '/org/members/bao')).toEqual({ role: 'MEMBER' });
    await expect(row(members, /Bao Le/).getByRole('combobox', { name: /Role of Bao Le/ })).toContainText('Member');
  });

  test('declining a role change sends nothing', async ({ page }) => {
    await open(page, '/admin/org/members');
    await chooseRole(page, row(table(page, 'Members'), /An Tran/), 'An Tran', /^Organization admin/);
    await confirm(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm(page)).toHaveCount(0);
    expect(await received(page, 'PATCH')).toHaveLength(0);
    await expect(row(table(page, 'Members'), /An Tran/).getByRole('combobox', { name: /Role of An Tran/ })).toContainText('Member');
  });

  test('filters members by role', async ({ page }) => {
    await open(page, '/admin/org/members');
    await page.getByRole('combobox', { name: /Filter by role/ }).click();
    await page.getByRole('option', { name: 'Organization admins' }).click();
    const members = table(page, 'Members');
    await expect(members.getByRole('row')).toHaveCount(2);
    await expect(row(members, /Linh Pham/)).toBeVisible();
    await page.getByRole('combobox', { name: /Filter by role/ }).click();
    await page.getByRole('option', { name: 'Members', exact: true }).click();
    await expect(row(members, /Linh Pham/)).toHaveCount(0);
    await expect(row(members, /Bao Le/)).toBeVisible();
  });

  test('removes a member, then reactivates them', async ({ page }) => {
    await open(page, '/admin/org/members');
    const members = table(page, 'Members');
    await expect(paneItem(page, 'Procurement')).toHaveText(/2$/);

    await row(members, /Dung Hoang/).getByRole('button', { name: /^Remove / }).click();
    await expect(confirm(page).getByRole('heading', { name: 'Remove Dung Hoang?' })).toBeVisible();
    await expect(confirm(page)).toContainText('their groups aren’t restored');
    await confirm(page).getByRole('button', { name: 'Remove member' }).click();

    await expect.poll(async () => (await received(page, 'DELETE', '/org/members/dung')).length).toBe(1);
    await expect(toast(page, 'Removed Dung Hoang')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Members · 11' })).toBeVisible();
    // Identity took them out of their groups too.
    await expect(paneItem(page, 'Procurement')).toHaveText(/1$/);
    await expect(row(members, /Dung Hoang/)).toHaveCount(0);

    // They are still listed, marked Removed, once removed accounts are shown.
    await expect(confirm(page)).toHaveCount(0);
    await tick(page.getByRole('checkbox', { name: 'Show removed (3)' }));
    const gone = row(members, /Dung Hoang/);
    await expect(gone).toContainText('Removed');
    await expect(gone.getByRole('combobox', { name: /Role of/ })).toHaveCount(0);
    await gone.getByRole('button', { name: /^Reactivate / }).click();
    await expect(confirm(page).getByRole('heading', { name: 'Reactivate Dung Hoang?' })).toBeVisible();
    await expect(confirm(page)).toContainText('Their groups aren’t restored, so add them back from each group.');
    await confirm(page).getByRole('button', { name: 'Reactivate' }).click();

    await expect.poll(async () => (await received(page, 'POST', '/org/members/dung/reactivate')).length).toBe(1);
    await expect(toast(page, 'Dung Hoang is active again')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Members · 12' })).toBeVisible();
    await expect(gone.getByRole('combobox', { name: /Role of Dung Hoang/ })).toContainText('Member');
    // Their groups did not come back.
    await expect(gone).not.toContainText('Procurement');
    await expect(paneItem(page, 'Procurement')).toHaveText(/1$/);
  });
});

test.describe('groups', () => {
  test('creates a group and renames it', async ({ page }) => {
    await open(page, '/admin/org/groups');
    await expect(heading(page, 'Northwind')).toBeVisible();
    const groups = table(page, 'Groups');
    await expect(groups.getByRole('row')).toHaveCount(5);
    await expect(row(groups, /^Finance/)).toContainText('Accounts payable, budgets and audits');
    // Who administers each group, and what is shared with it: a count of each kind.
    await expect(row(groups, /^Finance/)).toContainText('Linh Pham, Bao Le');
    await expect(row(groups, /^Finance/)).toContainText('1 agent · 1 skill · 1 document');
    await expect(row(groups, /^Engineering/)).toContainText('1 agent · 1 connector');
    // Documents are listed to a group's members only, so a group the viewer isn't in doesn't claim to have none.
    await expect(row(groups, /^Procurement/)).toContainText('No agents, skills or connectors yet');

    await page.getByRole('tabpanel').getByRole('button', { name: 'New group' }).click();
    const form = dialog(page);
    await expect(form.getByRole('heading', { name: 'New group' })).toBeVisible();
    const name = form.getByRole('textbox', { name: 'Name' });

    // Identity treats names as unique in any letter case.
    await name.fill('finance');
    await form.getByRole('button', { name: 'Create group' }).click();
    await expect(said(form, 'A group named “finance” already exists.')).toBeVisible();
    expect(await received(page, 'POST', '/org/groups')).toHaveLength(0);
    await name.fill('');
    await form.getByRole('button', { name: 'Create group' }).click();
    await expect(said(form, 'Enter a name.')).toBeVisible();

    await name.fill('Legal');
    await form.getByRole('textbox', { name: 'Description' }).fill('Contracts and compliance');
    await form.getByRole('button', { name: 'Create group' }).click();
    expect(await sentBody(page, 'POST', '/org/groups')).toEqual({ name: 'Legal', description: 'Contracts and compliance' });
    await expect(dialog(page)).toHaveCount(0);
    await expect(toast(page, 'Created Legal')).toBeVisible();
    await expect(row(groups, /^Legal/)).toContainText('New');
    await expect(row(groups, /^Legal/)).toContainText('Contracts and compliance');
    await expect(paneLink(page, 'Legal')).toBeVisible();
    await expect(page.getByRole('tab', { name: counted('Groups', 5) })).toBeVisible();

    await row(groups, /^Legal/).getByRole('button', { name: /^Edit / }).click();
    await expect(dialog(page).getByRole('heading', { name: 'Edit Legal' })).toBeVisible();
    const rename = dialog(page).getByRole('textbox', { name: 'Name' });
    await expect(rename).toHaveValue('Legal');
    await rename.fill('Legal and compliance');
    await dialog(page).getByRole('button', { name: 'Save' }).click();
    expect(await sentBody(page, 'PATCH', /^\/org\/groups\/g-/)).toEqual({ name: 'Legal and compliance', description: 'Contracts and compliance' });
    await expect(toast(page, 'Saved Legal and compliance')).toBeVisible();
    await expect(row(groups, /^Legal and compliance/)).toBeVisible();
    await expect(paneLink(page, 'Legal and compliance')).toBeVisible();
  });

  test('adds a sub-group under a group', async ({ page }) => {
    await open(page, '/admin/org/groups');
    const groups = table(page, 'Groups');
    // A sub-group can't hold sub-groups of its own.
    await expect(row(groups, /^Procurement/).getByRole('button', { name: /^Add a sub-group to / })).toHaveCount(0);
    await row(groups, /^Operations/).getByRole('button', { name: /^Add a sub-group to / }).click();
    await expect(dialog(page).getByRole('heading', { name: 'New sub-group of Operations' })).toBeVisible();
    await dialog(page).getByRole('textbox', { name: 'Name' }).fill('Travel');
    await dialog(page).getByRole('button', { name: 'Create group' }).click();
    const body = await sentBody(page, 'POST', '/org/groups');
    expect(body).toMatchObject({ name: 'Travel', parent_group_id: 'operations' });
    await expect(toast(page, 'Created Travel in Operations')).toBeVisible();
    await expect(paneLink(page, 'Travel')).toBeVisible();
  });

  test('adds people to a group and removes them', async ({ page }) => {
    await open(page, '/admin/org/members');
    await paneLink(page, 'Operations').click();
    // The tab stays Members when the place changes.
    await expect(page).toHaveURL(/#\/admin\/groups\/operations\/members$/);
    await expect(heading(page, 'Operations')).toBeVisible();
    const members = table(page, 'Members of Operations');
    await expect(row(members, /Em Ngo/)).toContainText('From sign-in');
    await expect(row(members, /Linh Pham/)).toContainText('Member');
    await expect(row(members, /Chi Vo/).getByRole('combobox', { name: /Role of Chi Vo/ })).toContainText('Group admin');

    await page.getByRole('button', { name: 'Add member' }).click();
    const add = dialog(page);
    await expect(add.getByRole('heading', { name: 'Add a member to Operations' })).toBeVisible();
    // Only active organization members who are not in the group are on offer; invitees can't be added yet.
    await expect(add.getByRole('radio', { name: /Em Ngo/ })).toHaveCount(0);
    await expect(add.getByRole('radio', { name: /Phuc Ly/ })).toHaveCount(0);
    await expect(add.getByRole('radio', { name: /anna\.ho@northwind\.example/ })).toBeDisabled();
    await expect(add.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
    await add.getByRole('searchbox', { name: 'Search people' }).fill('ha b');
    await add.getByRole('radio', { name: /Ha Bui/ }).click();
    await add.getByRole('button', { name: 'Add Ha Bui' }).click();

    expect(await sentBody(page, 'POST', '/org/groups/operations/members')).toEqual({ user_id: 'ha', role: 'MEMBER' });
    await expect(toast(page, 'Added Ha Bui to Operations')).toBeVisible();
    await expect(row(members, /Ha Bui/)).toContainText('Added by an admin');
    await expect(paneItem(page, 'Operations')).toHaveText(/4$/);

    // Make them a group admin; the toast offers to undo it.
    await chooseRole(page, row(members, /Ha Bui/), 'Ha Bui', /^Group admin/);
    expect(await sentBody(page, 'PATCH', '/org/groups/operations/members/ha')).toEqual({ role: 'GROUP_ADMIN' });
    await expect(toast(page, 'Ha Bui is now a group admin of Operations')).toBeVisible();
    await expect(row(members, /Ha Bui/).getByRole('combobox', { name: /Role of Ha Bui/ })).toContainText('Group admin');
    await toast(page, 'Ha Bui is now a group admin of Operations').getByRole('button', { name: 'Undo' }).click();
    await expect(row(members, /Ha Bui/).getByRole('combobox', { name: /Role of Ha Bui/ })).toContainText('Member');
    expect(await sentBody(page, 'PATCH', '/org/groups/operations/members/ha')).toEqual({ role: 'MEMBER' });

    // Removing asks first, says the removal outlasts a sign-in, and keeps them in the organization.
    await row(members, /Ha Bui/).getByRole('button', { name: /^Remove / }).click();
    await expect(confirm(page).getByRole('heading', { name: 'Remove Ha Bui from Operations?' })).toBeVisible();
    await expect(confirm(page)).toContainText('the removal stays when they sign in again');
    await confirm(page).getByRole('button', { name: 'Remove from group' }).click();
    await expect.poll(async () => (await received(page, 'DELETE', '/org/groups/operations/members/ha')).length).toBe(1);
    await expect(toast(page, 'Removed Ha Bui from Operations')).toBeVisible();
    await expect(row(members, /Ha Bui/)).toHaveCount(0);
    await expect(paneItem(page, 'Operations')).toHaveText(/3$/);

    // They are still a member of the organization and can be added back.
    await page.getByRole('button', { name: 'Add member' }).click();
    await expect(dialog(page).getByRole('radio', { name: /Ha Bui/ })).toBeVisible();
  });

  test('an organization admin who is in a group can leave it', async ({ page }) => {
    await open(page, '/admin/groups/operations/members');
    const members = table(page, 'Members of Operations');
    await row(members, /Linh Pham/).getByRole('button', { name: /^Leave / }).click();
    await expect(confirm(page).getByRole('heading', { name: 'Leave Operations?' })).toBeVisible();
    await confirm(page).getByRole('button', { name: 'Leave group' }).click();
    await expect.poll(async () => (await received(page, 'DELETE', '/org/groups/operations/members/linh')).length).toBe(1);
    await expect(toast(page, 'You left Operations')).toBeVisible();
    await expect(row(members, /Linh Pham/)).toHaveCount(0);
    // Leaving changes what this person may do, so the window syncs its roles again.
    expect(await syncs(page)).toBeGreaterThan(0);
  });

  test('edits a group’s name and description with the unsaved-changes pill', async ({ page }) => {
    await open(page, '/admin/groups/operations/settings');
    await expect(tab(page, 'Settings')).toHaveAttribute('aria-selected', 'true');
    const name = page.getByRole('textbox', { name: 'Name' });
    await expect(name).toHaveValue('Operations');
    await expect(page.getByRole('group', { name: 'Unsaved changes' })).toHaveCount(0);

    await name.fill('Operations and IT');
    const pill = page.getByRole('group', { name: 'Unsaved changes' });
    await expect(pill).toContainText('1 unsaved change');
    await expect(pill).toContainText('name');
    await page.getByRole('textbox', { name: 'Description' }).fill('Facilities and IT');
    await expect(pill).toContainText('2 unsaved changes');

    // Discard puts both back.
    await pill.getByRole('button', { name: 'Discard' }).click();
    await expect(name).toHaveValue('Operations');
    await expect(pill).toHaveCount(0);

    await name.fill('Operations and IT');
    await pill.getByRole('button', { name: 'Save' }).click();
    expect(await sentBody(page, 'PATCH', '/org/groups/operations')).toEqual({ name: 'Operations and IT' });
    await expect(toast(page, 'Saved Operations and IT')).toBeVisible();
    await expect(heading(page, 'Operations and IT')).toBeVisible();
    await expect(pill).toHaveCount(0);
    await expect(paneLink(page, 'Operations and IT')).toBeVisible();
  });

  test('a group admin renames their group', async ({ page }) => {
    await open(page, '/admin/groups/finance/settings', { role: 'group-admin' });
    await page.getByRole('textbox', { name: 'Name' }).fill('Finance team');
    await page.getByRole('button', { name: 'Save' }).click();
    expect(await sentBody(page, 'PATCH', '/org/groups/finance')).toEqual({ name: 'Finance team' });
    await expect(heading(page, 'Finance team')).toBeVisible();
  });

  test('names the organization from its Settings', async ({ page }) => {
    await open(page, '/admin/org/settings');
    await expect(page.getByRole('textbox', { name: 'Identifier' })).toHaveValue('northwind');
    await expect(page.getByRole('textbox', { name: 'Identifier' })).toHaveAttribute('readonly', '');
    await page.getByRole('textbox', { name: 'Name' }).fill('Northwind Traders');
    await page.getByRole('button', { name: 'Save' }).click();
    expect(await sentBody(page, 'PATCH', '/org')).toEqual({ name: 'Northwind Traders' });
    await expect(toast(page, 'Organization renamed to Northwind Traders')).toBeVisible();
    await expect(heading(page, 'Northwind Traders')).toBeVisible();
    await expect(paneLink(page, 'Northwind Traders')).toBeVisible();
  });

  test('deleting a group asks first, keeps its sub-groups, and goes back to Groups', async ({ page }) => {
    await open(page, '/admin/org/groups');
    const groups = table(page, 'Groups');

    await row(groups, /^Finance/).getByRole('button', { name: /^Delete / }).click();
    await expect(confirm(page).getByRole('heading', { name: 'Delete “Finance”?' })).toBeVisible();
    // The copy says what Identity does: sub-groups are kept.
    await expect(confirm(page)).toContainText('Its sub-groups stay and become groups of their own.');
    await confirm(page).getByRole('button', { name: 'Cancel' }).click();
    expect(await received(page, 'DELETE')).toHaveLength(0);

    await row(groups, /^Finance/).getByRole('button', { name: /^Delete / }).click();
    await confirm(page).getByRole('button', { name: 'Delete group' }).click();
    await expect.poll(async () => (await received(page, 'DELETE', '/org/groups/finance')).length).toBe(1);
    await expect(toast(page, 'Deleted Finance')).toBeVisible();
    await expect(row(groups, /^Finance/)).toHaveCount(0);
    // Procurement is now a group of its own, no longer indented under anything.
    await expect(row(groups, /^Procurement/)).toBeVisible();
    await expect(page.getByRole('tab', { name: counted('Groups', 3) })).toBeVisible();
  });

  test('a group that no longer exists says so and offers a way back', async ({ page }) => {
    await open(page, '/admin/groups/gone/members');
    await expect(page.getByRole('status').filter({ hasText: 'It may have been deleted.' })).toBeVisible();
    await page.getByRole('link', { name: 'Back to Admin' }).click();
    await expect(page).toHaveURL(/#\/admin\/org\/members$/);
    await expect(page.getByRole('heading', { name: 'Members · 12' })).toBeVisible();
  });
});

test.describe('what is shared', () => {
  test('lists the agents shared with the organization and hides one from members', async ({ page }) => {
    await open(page, '/admin/org/agents');
    await expect(tab(page, 'Agents')).toHaveAttribute('aria-selected', 'true');
    const agents = table(page, 'Agents');
    // Shared agents only: the admin's own personal agent isn't one of them.
    await expect(agents.getByRole('row')).toHaveCount(5);
    await expect(page.getByRole('link', { name: 'My scratchpad' })).toHaveCount(0);
    await expect(row(agents, /Research assistant/)).toContainText('Everyone in Northwind');
    await expect(row(agents, /Research assistant/)).toContainText('GPT‑5.4 mini');
    await expect(row(agents, /Ledger helper/)).toContainText('Group · Finance');
    await expect(row(agents, /Contract reviewer/)).toContainText('Claude Sonnet');
    await expect(page.getByRole('radio', { name: 'Hidden 1' })).toBeVisible();
    // A name opens the agent in the Agents screen, and New agent starts one there.
    await expect(page.getByRole('link', { name: 'Research assistant' })).toHaveAttribute('href', /agents\/a-research$/);
    await expect(page.getByRole('link', { name: 'New agent' })).toHaveAttribute('href', /agents\/new$/);

    const toggle = (name: string) => agents.getByRole('button', { name: `Hidden from members: ${name}` });
    await expect(toggle('Research assistant')).toHaveAttribute('aria-pressed', 'false');
    await expect(toggle('Contract reviewer')).toHaveAttribute('aria-pressed', 'true');
    await toggle('Research assistant').click();
    expect(await sentBody(page, 'PATCH', '/agents/a-research')).toEqual({ hidden_from_members: true });
    await expect(toast(page, 'Research assistant is hidden from members')).toBeVisible();
    await expect(toggle('Research assistant')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('radio', { name: 'Hidden 2' })).toBeVisible();

    // Undo puts it back.
    await toast(page, 'Research assistant is hidden from members').getByRole('button', { name: 'Undo' }).click();
    await expect(toggle('Research assistant')).toHaveAttribute('aria-pressed', 'false');
    expect(await sentBody(page, 'PATCH', '/agents/a-research')).toEqual({ hidden_from_members: false });

    // The filter narrows the list.
    await page.getByRole('radio', { name: /^Hidden \d/ }).click();
    await expect(agents.getByRole('row')).toHaveCount(2);
    await expect(row(agents, /Contract reviewer/)).toBeVisible();
  });

  test('deleting an agent asks first', async ({ page }) => {
    await open(page, '/admin/org/agents');
    const agents = table(page, 'Agents');
    await row(agents, /Runbook guide/).getByRole('button', { name: /^Delete / }).click();
    await expect(confirm(page).getByRole('heading', { name: 'Delete “Runbook guide”?' })).toBeVisible();
    await expect(confirm(page)).toContainText('It’s removed for everyone it’s shared with. This can’t be undone.');
    await confirm(page).getByRole('button', { name: 'Cancel' }).click();
    expect(await received(page, 'DELETE')).toHaveLength(0);
    await expect(row(agents, /Runbook guide/)).toBeVisible();

    await row(agents, /Runbook guide/).getByRole('button', { name: /^Delete / }).click();
    await confirm(page).getByRole('button', { name: 'Delete agent' }).click();
    await expect.poll(async () => (await received(page, 'DELETE', '/agents/a-runbook')).length).toBe(1);
    await expect(toast(page, 'Deleted Runbook guide')).toBeVisible();
    await expect(row(agents, /Runbook guide/)).toHaveCount(0);
  });

  test('lists a group’s own agents, skills and connectors', async ({ page }) => {
    await open(page, '/admin/groups/engineering/agents');
    await expect(page.getByRole('link', { name: 'Runbook guide' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Research assistant' })).toHaveCount(0);

    await tab(page, 'Skills').click();
    await expect(page.getByRole('heading', { name: 'No skills are shared here yet.' })).toBeVisible();

    await tab(page, 'Connectors').click();
    await expect(row(table(page, 'Connectors'), /Sentry/)).toContainText('Group · Engineering');
    // The hosted connectors belong to the organization, not to a group.
    await expect(page.getByRole('heading', { name: 'Built in · on for everyone' })).toHaveCount(0);
  });

  test('hides a skill from members', async ({ page }) => {
    await open(page, '/admin/org/skills');
    const skills = table(page, 'Skills');
    await expect(row(skills, /Meeting notes/)).toContainText('/meeting-notes');
    await expect(row(skills, /Meeting notes/)).toContainText('ZIP');
    await expect(row(skills, /Release notes/)).toContainText('FORM');
    await expect(page.getByRole('button', { name: 'Upload .zip' })).toBeVisible();
    await skills.getByRole('button', { name: 'Hidden from members: Meeting notes' }).click();
    expect(await sentBody(page, 'PATCH', '/skills/s-meeting')).toMatchObject({ hidden_from_members: true });
    await expect(toast(page, 'Meeting notes is hidden from members')).toBeVisible();
  });

  test('uploads a skill package for the organization', async ({ page }) => {
    await open(page, '/admin/org/skills');
    await page.locator('input[type=file]').setInputFiles({ name: 'contract-review.zip', mimeType: 'application/zip', buffer: Buffer.from('fixture archive') });
    const upload = dialog(page);
    await expect(upload.getByRole('heading', { name: 'Upload a skill package' })).toBeVisible();
    // The name starts from the file's, and it goes to the organization unless another place is chosen.
    const name = upload.getByRole('textbox', { name: 'Name' });
    await expect(name).toHaveValue('contract-review');
    await expect(upload.getByRole('combobox', { name: /Share with/ })).toContainText('Everyone in Northwind');
    await name.fill('Contract review');
    await upload.getByRole('button', { name: 'Upload', exact: true }).click();

    expect(await sentBody(page, 'POST', '/skills/confirm-upload')).toEqual({ upload_id: 'upload-1', display_name: 'Contract review', visibility: 'ORG' });
    await expect(toast(page, 'Uploaded Contract review')).toBeVisible();
    const skills = table(page, 'Skills');
    await expect(row(skills, /Contract review/)).toContainText('/contract-review');
    await expect(row(skills, /Contract review/)).toContainText('ZIP');
    // The package itself went to storage before the service was told about it.
    expect((await received(page, 'PUT', '/agent-skills/bundle.zip')).map((request) => request.bytes)).toEqual([15]);
  });

  test('uploads a skill package to one group from that group’s page', async ({ page }) => {
    await open(page, '/admin/groups/finance/skills');
    await page.locator('input[type=file]').setInputFiles({ name: 'close.zip', mimeType: 'application/zip', buffer: Buffer.from('fixture archive') });
    // A group's page offers only that group.
    await expect(dialog(page).getByRole('combobox', { name: /Share with/ })).toBeDisabled();
    await expect(dialog(page).getByRole('combobox', { name: /Share with/ })).toContainText('Group · Finance');
    await dialog(page).getByRole('button', { name: 'Upload', exact: true }).click();
    expect(await sentBody(page, 'POST', '/skills/confirm-upload')).toEqual({ upload_id: 'upload-1', display_name: 'close', visibility: 'GROUP', group_id: 'finance' });
  });

  test('asks for a name before it sends a skill package', async ({ page }) => {
    await open(page, '/admin/org/skills');
    await page.locator('input[type=file]').setInputFiles({ name: 'unnamed.zip', mimeType: 'application/zip', buffer: Buffer.from('fixture archive') });
    await dialog(page).getByRole('textbox', { name: 'Name' }).fill('   ');
    await dialog(page).getByRole('button', { name: 'Upload', exact: true }).click();
    await expect(said(dialog(page), 'Enter a name.')).toBeVisible();
    expect(await received(page, 'POST', '/skills/upload-url')).toHaveLength(0);
  });

  test('says inside the dialog when a skill package is not accepted, and lets it be dropped', async ({ page }) => {
    await open(page, '/admin/org/skills');
    await page.locator('input[type=file]').setInputFiles({ name: 'broken.zip', mimeType: 'application/zip', buffer: Buffer.from('invalid archive') });
    await dialog(page).getByRole('button', { name: 'Upload', exact: true }).click();
    await expect(dialog(page).getByRole('alert')).toHaveText('Couldn’t upload the package. Check that it’s a valid skill .zip and try again.');
    // Nothing was added, and the dialog stays for another try.
    await expect(row(table(page, 'Skills'), /broken/)).toHaveCount(0);
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog(page)).toHaveCount(0);
  });

  test('closes the skill dialog and syncs access when Agent management refuses because the role changed', async ({ page }) => {
    await open(page, '/admin/org/skills');
    await page.locator('input[type=file]').setInputFiles({ name: 'late.zip', mimeType: 'application/zip', buffer: Buffer.from('fixture archive') });
    const before = await syncs(page);
    await setServerRole(page, 'member');
    await dialog(page).getByRole('button', { name: 'Upload', exact: true }).click();
    await expect(page).toHaveURL(/#\/chat/);
    await expect(dialog(page)).toHaveCount(0);
    await expect(adminLink(page)).toHaveCount(0);
    expect(await syncs(page)).toBeGreaterThan(before);
  });

  test('checks a connector’s server on request and lists the built-in ones', async ({ page }) => {
    await open(page, '/admin/org/connectors');
    const connectors = table(page, 'Connectors');
    await expect(row(connectors, /GitHub/)).toContainText('github · 18 tools');
    await expect(row(connectors, /GitHub/)).toContainText('OAuth');
    await expect(row(connectors, /Sentry/)).toContainText('Token');
    await expect(row(connectors, /GitHub/)).toContainText('Not checked');

    await row(connectors, /GitHub/).getByRole('button', { name: /^Test / }).click();
    await expect(row(connectors, /GitHub/)).toContainText('Reachable');
    await row(connectors, /Sentry/).getByRole('button', { name: /^Test / }).click();
    await expect(row(connectors, /Sentry/)).toContainText('Not reachable');
    await expect(row(connectors, /Sentry/)).toContainText('Connection refused');
    expect(await received(page, 'POST', /\/mcp-connectors\/c-(github|sentry)\/test$/)).toHaveLength(2);

    // Built in, on for everyone: one card each, the way the board words them.
    await expect(page.getByRole('heading', { name: 'Built in · on for everyone' })).toBeVisible();
    await expect(page.getByText('Search and read the knowledge base. No credentials.')).toBeVisible();
    await expect(page.getByText('Read and change each person’s own calendar.')).toBeVisible();
    await expect(page.getByText('Configured by the deployment. Sends queries outside kAI.')).toBeVisible();

    await row(connectors, /GitHub/).getByRole('button', { name: /^Remove / }).click();
    await expect(confirm(page).getByRole('heading', { name: 'Remove “GitHub”?' })).toBeVisible();
    await confirm(page).getByRole('button', { name: 'Cancel' }).click();
    expect(await received(page, 'DELETE')).toHaveLength(0);
  });

  test('lists the organization’s documents with their status, and deletes one after confirming', async ({ page }) => {
    await open(page, '/admin/org/knowledge');
    await expect(page.getByText('Documents everyone in Northwind can search and mention.')).toBeVisible();
    await expect(page.getByText('Updating while 2 are processing.')).toBeVisible();
    const documents = table(page, 'Documents');
    await expect(documents.getByRole('row')).toHaveCount(5);
    await expect(row(documents, /Q3 board pack/)).toContainText('Indexing');
    await expect(row(documents, /Q3 board pack/)).toContainText('Linh Pham');
    await expect(row(documents, /Holiday calendar/)).toContainText('Queued');
    await expect(row(documents, /Brand guidelines/)).toContainText('Failed');
    await expect(row(documents, /Brand guidelines/)).toContainText('The file has no text to read. Upload a version that does.');
    await expect(row(documents, /Brand guidelines/)).toContainText('An Tran');
    await expect(row(documents, /Employee handbook/)).toContainText('Ready');
    // Documents of groups aren't the organization's.
    await expect(row(documents, /Supplier audit/)).toHaveCount(0);

    await page.getByRole('radio', { name: /^Failed/ }).click();
    await expect(documents.getByRole('row')).toHaveCount(2);

    await row(documents, /Brand guidelines/).getByRole('button', { name: /^Delete / }).click();
    await expect(confirm(page).getByRole('heading', { name: 'Delete “Brand guidelines”?' })).toBeVisible();
    await confirm(page).getByRole('button', { name: 'Delete document' }).click();
    await expect.poll(async () => (await received(page, 'DELETE', '/documents/d-brand')).length).toBe(1);
    await expect(toast(page, 'Deleted Brand guidelines')).toBeVisible();
  });

  test('uploads a document to the organization, then watches it become ready', async ({ page }) => {
    await open(page, '/admin/org/knowledge');
    await page.getByRole('button', { name: /^Upload\b/ }).click();
    const upload = dialog(page);
    await expect(upload.getByRole('heading', { name: 'Upload documents' })).toBeVisible();
    await upload.locator('input[type=file]').setInputFiles({ name: 'proof.txt', mimeType: 'text/plain', buffer: Buffer.from('proof') });
    // It goes where this tab is: the organization.
    await expect(upload.getByRole('combobox', { name: 'Who can see them' })).toContainText('Everyone in Northwind');
    await upload.getByRole('button', { name: 'Upload', exact: true }).click();

    expect(await sentBody(page, 'POST', '/ingestion/upload')).toMatchObject({ filename: 'proof.txt', scope_type: 'ORG', scope_id: 'org' });
    await expect.poll(async () => (await received(page, 'PUT', '/knowledge/up/proof.txt')).map((request) => request.bytes)).toEqual([5]);
    await expect.poll(async () => (await received(page, 'POST', '/ingestion/job-up/confirm')).length).toBe(1);
    await upload.getByRole('button', { name: 'Close' }).first().click();
    // The list follows the job until it is done.
    await expect(row(table(page, 'Documents'), /proof/)).toContainText('Ready');
  });

  test('uploads a document to a group the person administers and is in', async ({ page }) => {
    await open(page, '/admin/groups/finance/knowledge');
    await page.getByRole('button', { name: /^Upload\b/ }).click();
    await dialog(page).locator('input[type=file]').setInputFiles({ name: 'ledger.txt', mimeType: 'text/plain', buffer: Buffer.from('ledger') });
    await dialog(page).getByRole('button', { name: 'Upload', exact: true }).click();
    expect(await sentBody(page, 'POST', '/ingestion/upload')).toMatchObject({ filename: 'ledger.txt', scope_type: 'GROUP', scope_id: 'finance' });
  });

  test('lists a group’s documents to its members and says why others see none', async ({ page }) => {
    // Linh is in Finance: they see its documents.
    await open(page, '/admin/groups/finance/knowledge');
    await expect(row(table(page, 'Documents'), /Supplier audit 2026/)).toContainText('Ready');
    await expect(page.getByText('Documents are listed to the group’s members.')).toHaveCount(0);

    // Linh is not in Procurement. Identity lets them administer it; the Knowledge service lists its documents to members.
    await paneLink(page, 'Procurement').click();
    await expect(page).toHaveURL(/#\/admin\/groups\/procurement\/knowledge$/);
    await expect(page.getByText('Documents are listed to the group’s members.')).toBeVisible();
    await expect(page.getByText(/You’re not in Procurement/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Upload', exact: true })).toBeDisabled();
  });
});

test.describe('loading, failing and empty', () => {
  test('shows a loading state while the people are read, then the people', async ({ page }) => {
    await open(page, '/admin/org/members', { delay: 1500 });
    const loading = page.getByRole('tabpanel', { name: 'Members' }).getByRole('status', { name: 'Loading…' });
    await expect(loading).toHaveAttribute('aria-busy', 'true');
    // The page is not blank meanwhile: the tabs are there to move between.
    await expect(page.getByRole('tab', { name: /^Groups/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Members · 12' })).toBeVisible();
    await expect(loading).toHaveCount(0);
  });

  test('says which list could not load, and reads it again on retry', async ({ page }) => {
    await open(page, '/admin/org/agents', { failShared: true });
    const names = ['Agents', 'Skills', 'Connectors', 'Knowledge'];
    for (const name of names) {
      if (name !== 'Agents') await tab(page, name).click();
      await expect(page.getByRole('tabpanel', { name }).getByRole('alert')).toContainText('Couldn’t load this.');
    }
    // The people loaded: only the shared lists failed, so nothing else is hidden.
    await expect(tab(page, 'Members')).toBeVisible();

    await flip(page, 'failShared', false);
    for (const name of names) {
      await tab(page, name).click();
      await page.getByRole('tabpanel', { name }).getByRole('button', { name: 'Try again' }).click();
      await expect(table(page, name === 'Knowledge' ? 'Documents' : name)).toBeVisible();
    }
  });

  test('keeps a confirmation open and says so when the change fails, then goes through on a second try', async ({ page }) => {
    await open(page, '/admin/org/members');
    await flip(page, 'failWrites', true);
    await chooseRole(page, row(table(page, 'Members'), /Bao Le/), 'Bao Le', /^Organization admin/);
    await confirm(page).getByRole('button', { name: 'Make admin' }).click();
    await expect(confirm(page)).toContainText('Couldn’t change the role. Try again.');
    await expect(toast(page, /Bao Le is now/)).toHaveCount(0);
    await expect(row(table(page, 'Members'), /Bao Le/).getByRole('combobox', { name: /Role of Bao Le/ })).toContainText('Member');

    await flip(page, 'failWrites', false);
    await confirm(page).getByRole('button', { name: 'Make admin' }).click();
    await expect(toast(page, 'Bao Le is now an organization admin')).toBeVisible();
    await expect(confirm(page)).toHaveCount(0);
  });

  test('keeps the invitation open and says so when inviting fails', async ({ page }) => {
    await open(page, '/admin/org/members');
    await flip(page, 'failWrites', true);
    await page.getByRole('button', { name: 'Invite people' }).click();
    await dialog(page).getByRole('textbox', { name: 'Email' }).fill('retry@northwind.example');
    await dialog(page).getByRole('button', { name: 'Invite', exact: true }).click();
    await expect(said(dialog(page), 'Couldn’t invite them. Try again.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Invited · 2' })).toBeVisible();

    await flip(page, 'failWrites', false);
    await dialog(page).getByRole('button', { name: 'Invite', exact: true }).click();
    await expect(toast(page, 'Invited retry@northwind.example')).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);
  });

  test('invites you to start when nothing is shared yet', async ({ page }) => {
    await open(page, '/admin/org/groups', { empty: true });
    await expect(pane(page).getByText('No groups yet. Create one to share things with a team.')).toBeVisible();
    await expect(page.getByRole('tabpanel', { name: 'Groups' }).getByRole('heading', { name: 'No groups yet.' })).toBeVisible();
    await expect(page.getByRole('tabpanel', { name: 'Groups' }).getByRole('button', { name: 'New group' })).toBeVisible();

    await tab(page, 'Members').click();
    await expect(page.getByRole('heading', { name: 'Invited · 0' })).toBeVisible();
    await expect(page.getByText('No pending invitations.')).toBeVisible();
    await tab(page, 'Knowledge').click();
    await expect(page.getByRole('heading', { name: 'Nothing shared here yet. Upload a document to start.' })).toBeVisible();
    await tab(page, 'Agents').click();
    await expect(page.getByRole('heading', { name: 'No agents are shared here yet.' })).toBeVisible();
    await tab(page, 'Skills').click();
    await expect(page.getByRole('heading', { name: 'No skills are shared here yet.' })).toBeVisible();
    await tab(page, 'Connectors').click();
    await expect(page.getByRole('heading', { name: 'No servers are shared here yet.' })).toBeVisible();
    // The hosted connectors are the organization's own, whatever it has added.
    await expect(page.getByRole('heading', { name: 'Built in · on for everyone' })).toBeVisible();
  });
});

test.describe('searching', () => {
  test('finds members by name or email, together with the role filter, and clears the search', async ({ page }) => {
    await open(page, '/admin/org/members');
    const members = table(page, 'Members');
    const search = page.getByRole('searchbox', { name: 'Search members' });
    await page.getByRole('button', { name: 'Next page' }).click();
    await expect(page.getByText('11–12 of 12')).toBeVisible();

    // A search starts from the first page again and ignores letter case; paging goes away when everything fits.
    await search.fill('BUI');
    await expect(members.getByRole('row')).toHaveCount(2);
    await expect(row(members, /Ha Bui/)).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Pagination' })).toHaveCount(0);
    await search.fill('oanh@');
    await expect(row(members, /Oanh Vu/)).toBeVisible();
    await expect(members.getByRole('row')).toHaveCount(2);

    // The search narrows what the role filter shows, and one button undoes both.
    await search.fill('');
    await page.getByRole('combobox', { name: /Filter by role/ }).click();
    await page.getByRole('option', { name: 'Organization admins' }).click();
    await search.fill('bao');
    await expect(page.getByRole('heading', { name: 'No one matches.' })).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(search).toHaveValue('');
    await expect(page.getByRole('combobox', { name: /Filter by role/ })).toContainText('All roles');
    await expect(members.getByRole('row')).toHaveCount(11);
  });

  test('finds people in a group', async ({ page }) => {
    await open(page, '/admin/groups/operations/members');
    const members = table(page, 'Members of Operations');
    await page.getByRole('searchbox', { name: 'Search members' }).fill('em@');
    await expect(members.getByRole('row')).toHaveCount(2);
    await expect(row(members, /Em Ngo/)).toBeVisible();
    await page.getByRole('searchbox', { name: 'Search members' }).fill('nobody');
    await expect(page.getByRole('heading', { name: 'No one matches.' })).toBeVisible();
  });

  test('finds documents by title, file name or who uploaded them', async ({ page }) => {
    await open(page, '/admin/org/knowledge');
    const documents = table(page, 'Documents');
    const search = page.getByRole('searchbox', { name: 'Search documents' });
    await search.fill('brand');
    await expect(documents.getByRole('row')).toHaveCount(2);
    await expect(row(documents, /Brand guidelines/)).toBeVisible();
    await search.fill('handbook.docx');
    await expect(row(documents, /Employee handbook/)).toBeVisible();
    await expect(documents.getByRole('row')).toHaveCount(2);
    await search.fill('linh');
    await expect(documents.getByRole('row')).toHaveCount(3);
    await search.fill('zzzz');
    await expect(page.getByRole('heading', { name: 'No documents match this filter.' })).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(documents.getByRole('row')).toHaveCount(5);
  });
});

test.describe('settings', () => {
  test('checks a group’s name before saving, and saves with Ctrl+S', async ({ page }) => {
    await open(page, '/admin/groups/operations/settings');
    const name = page.getByRole('textbox', { name: 'Name' });
    await name.fill('');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Enter a name.').first()).toBeVisible();
    await expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(await received(page, 'PATCH')).toHaveLength(0);

    // Identity treats names as unique in any letter case, so this is refused before asking.
    await name.fill('finance');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('A group named “finance” already exists.').first()).toBeVisible();
    expect(await received(page, 'PATCH')).toHaveLength(0);

    await name.fill('Facilities');
    await name.press('Control+s');
    expect(await sentBody(page, 'PATCH', '/org/groups/operations')).toEqual({ name: 'Facilities' });
    await expect(toast(page, 'Saved Facilities')).toBeVisible();
    await expect(page.getByRole('group', { name: 'Unsaved changes' })).toHaveCount(0);
  });

  test('keeps the draft and says so when saving fails', async ({ page }) => {
    await open(page, '/admin/org/settings');
    await flip(page, 'failWrites', true);
    await page.getByRole('textbox', { name: 'Name' }).fill('Northwind Traders');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(toast(page, 'Couldn’t save. Try again.')).toBeVisible();
    await expect(page.getByRole('group', { name: 'Unsaved changes' })).toContainText('1 unsaved change');
    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('Northwind Traders');
  });

  test('lists a group’s sub-groups in its Settings, and a sub-group has none', async ({ page }) => {
    await open(page, '/admin/groups/finance/settings');
    await expect(page.getByRole('heading', { name: 'Sub-groups' })).toBeVisible();
    const procurement = page.getByRole('tabpanel', { name: 'Settings' }).getByRole('listitem').filter({ hasText: 'Procurement' });
    await expect(procurement).toContainText('2 members');
    await procurement.getByRole('button', { name: 'Edit Procurement' }).click();
    await expect(dialog(page).getByRole('heading', { name: 'Edit Procurement' })).toBeVisible();
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog(page)).toHaveCount(0);

    await page.getByRole('button', { name: 'Add sub-group' }).click();
    await expect(dialog(page).getByRole('heading', { name: 'New sub-group of Finance' })).toBeVisible();
    await dialog(page).getByRole('button', { name: 'Cancel' }).click();

    // A sub-group can't hold sub-groups, so the page doesn't offer them.
    await page.goto('/#/admin/groups/procurement/settings');
    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue('Procurement');
    await expect(page.getByRole('heading', { name: 'Sub-groups' })).toHaveCount(0);
    await expect(page.getByText('Who can change this')).toBeVisible();
  });

  test('deletes a group from its Settings and goes back to Groups', async ({ page }) => {
    await open(page, '/admin/groups/operations/settings');
    await page.getByRole('button', { name: 'Delete group…' }).click();
    await expect(confirm(page).getByRole('heading', { name: 'Delete “Operations”?' })).toBeVisible();
    // It has no sub-groups, so the copy doesn't speak of them.
    await expect(confirm(page)).not.toContainText('sub-groups');
    await confirm(page).getByRole('button', { name: 'Delete group' }).click();
    await expect.poll(async () => (await received(page, 'DELETE', '/org/groups/operations')).length).toBe(1);
    await expect(page).toHaveURL(/#\/admin\/org\/groups$/);
    await expect(toast(page, 'Deleted Operations')).toBeVisible();
    await expect(row(table(page, 'Groups'), /^Operations/)).toHaveCount(0);
  });
});

test.describe('a narrow window', () => {
  test.use({ viewport: { width: 1000, height: 700 } });

  test('keeps the actions, the tables and the save bar within reach', async ({ page }) => {
    await open(page, '/admin/org/members');
    await expect(page.getByRole('heading', { name: 'Members · 12' })).toBeVisible();
    // The invite button sits under the sentence when the pane is too narrow for both, and is still on screen.
    await expect(page.getByRole('button', { name: 'Invite people' })).toBeInViewport();
    await expect(page.getByRole('searchbox', { name: 'Search members' })).toBeVisible();
    // Wide tables scroll inside themselves: the window never scrolls sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

    await tab(page, 'Settings').click();
    await page.getByRole('textbox', { name: 'Name' }).fill('Northwind Traders');
    await expect(page.getByRole('button', { name: 'Save' })).toBeInViewport();
    await expect(page.getByRole('button', { name: 'Discard' })).toBeInViewport();
    await expect(page.getByRole('group', { name: 'Unsaved changes' })).toContainText('1 unsaved change');
  });
});

test.describe('the window Tauri opens at', () => {
  test.use({ viewport: { width: 1280, height: 820 } });

  test('shows every table whole, so no action is pushed out of sight', async ({ page }) => {
    await open(page, '/admin/org/members');
    await expect(page.getByRole('heading', { name: 'Members · 12' })).toBeVisible();
    // The column minimums are chosen so that a table fits the width the detail pane has here. One that did not would scroll
    // sideways inside itself and hide its last column, which holds the actions. A pixel or two of rounding is not a scroll bar.
    const overhang = (name: string) => table(page, name).evaluate((element) => {
      let scroller = element.parentElement;
      while (scroller && getComputedStyle(scroller).overflowX === 'visible') scroller = scroller.parentElement;
      return scroller ? scroller.scrollWidth - scroller.clientWidth : 0;
    });
    for (const name of ['Pending invitations', 'Members']) expect(await overhang(name), name).toBeLessThanOrEqual(2);
    for (const [section, name] of [['Groups', 'Groups'], ['Knowledge', 'Documents'], ['Agents', 'Agents'], ['Skills', 'Skills'], ['Connectors', 'Connectors']]) {
      await tab(page, section).click();
      await expect(table(page, name)).toBeVisible();
      expect(await overhang(name), name).toBeLessThanOrEqual(2);
    }
  });
});

test.describe('Vietnamese', () => {
  test('speaks Vietnamese in a group, in Knowledge and in Settings', async ({ page }) => {
    await open(page, '/admin/groups/operations/members', { locale: 'vi' });
    await expect(page.getByRole('table', { name: 'Thành viên của Operations' })).toBeVisible();
    await expect(page.getByRole('searchbox', { name: 'Tìm thành viên' })).toBeVisible();

    await tab(page, 'Tri thức').click();
    await expect(page.getByRole('button', { name: /^Tải lên/ })).toBeVisible();
    await tab(page, 'Cài đặt').click();
    await expect(page.getByRole('textbox', { name: 'Tên' })).toHaveValue('Operations');
    await page.getByRole('textbox', { name: 'Tên' }).fill('Vận hành');
    await expect(page.getByRole('group', { name: 'Thay đổi chưa lưu' })).toContainText('1 thay đổi chưa lưu');

    await page.goto('/#/admin/org/knowledge');
    await expect(page.getByRole('table', { name: 'Tài liệu' })).toBeVisible();
    await expect(page.getByRole('radio', { name: /^Tất cả/ })).toBeVisible();
    await expect(page.getByRole('searchbox', { name: 'Tìm tài liệu' })).toBeVisible();
    // Every message exists in both languages: a missing one would show its key.
    await expect(page.locator('body')).not.toContainText(/\bad\.[a-z]+\.?[a-zA-Z.]*\b/);
  });
});
