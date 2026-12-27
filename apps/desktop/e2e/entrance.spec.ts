import { expect, test, type Page } from '@playwright/test';
import { adminFixture } from './admin-fixture';
import { calendarFixture } from './calendar-fixture';
import { installFixture } from './chat-fixture';
import { settled } from './motion';
import { settingsFixture } from './settings-fixture';
import { behave, release, workspaceFixture } from './workspace-fixture';

test.use({ viewport: { width: 1300, height: 760 } });

type Entrance = { left: number; from: string; duration: number };

/** Remembers where everything that enters sits and where it comes from. */
async function open(page: Page, path: string) {
  await page.addInitScript(() => {
    const entered: Entrance[] = [];
    Object.assign(window, { entered });
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, frames, options) {
      if (typeof options === 'object' && options.id === 'entrance') {
        const [first] = frames as Keyframe[];
        entered.push({ left: Math.round(this.getBoundingClientRect().left), from: String(first.transform), duration: Number(options.duration) });
      }
      return animate.call(this, frames, options);
    };
  });
  await page.goto(`/#${path}`);
  await page.getByRole('button', { name: 'Sign in with your browser' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

const entered = (page: Page) => page.evaluate(() => (window as unknown as { entered: Entrance[] }).entered);
/** What has entered since the last look. */
const forget = (page: Page) => page.evaluate(() => { (window as unknown as { entered: Entrance[] }).entered.length = 0; });
test('a page brings its list in from the side and the rest from below, and a section enters beside the list that stays', async ({ page }) => {
  await settingsFixture(page, { consent: 'granted' });
  await open(page, '/settings/profile');
  await settled(page);
  const list = Math.round((await page.getByRole('navigation', { name: 'Settings sections' }).boundingBox())!.x);
  const arrival = await entered(page);
  expect(arrival).toContainEqual({ left: list, from: 'translateX(-35%)', duration: 550 });
  expect(arrival.filter(({ left }) => left > list).map(({ from }) => from)).toContain('translateY(16px)');

  await forget(page);
  await page.getByRole('link', { name: /^Keyboard/ }).click();
  await expect.poll(async () => (await entered(page)).length).toBeGreaterThan(0);
  expect(Math.min(...(await entered(page)).map(({ left }) => left))).toBeGreaterThan(list);
});

test('what loads late enters at the same speed as the page', async ({ page }) => {
  await workspaceFixture(page, {});
  await open(page, '/chat');
  await behave(page, { holdLists: true });
  await page.getByRole('link', { name: 'Agents', exact: true }).click();
  await expect(page.locator('.astryx-skeleton').first()).toBeVisible();
  await settled(page);
  await forget(page);
  await release(page);
  await expect(page.getByRole('link', { name: /Shared reviewer/ })).toBeVisible();
  const arrival = await entered(page);
  expect(arrival.length).toBeGreaterThan(0);
  expect(new Set(arrival.map(({ duration }) => duration))).toEqual(new Set([550]));
});

test('an admin tab enters under the tabs, which stay', async ({ page }) => {
  await adminFixture(page, {});
  await open(page, '/admin/org/groups');
  const tabs = page.getByRole('tablist').first();
  await forget(page);
  await page.getByRole('tab', { name: /Members/ }).click();
  await expect.poll(async () => (await entered(page)).length).toBeGreaterThan(0);
  // Nothing around the tabs moves.
  expect(await tabs.evaluate((element) => {
    for (let node: Element | null = element; node; node = node.parentElement) if (node.getAnimations().some(({ id }) => id === 'entrance')) return true;
    return false;
  })).toBe(false);
});

test('the calendar brings its panel in from the side, and enters when its dates change', async ({ page }) => {
  await calendarFixture(page, {});
  await open(page, '/calendar/week/2026-07-15');
  await expect.poll(async () => (await entered(page)).map(({ from }) => from)).toContain('translateX(-35%)');
  await forget(page);
  await page.getByRole('radio', { name: 'Month' }).click();
  await expect.poll(async () => (await entered(page)).length).toBeGreaterThan(0);
});

test('starting a chat does not move it when its address changes, and its row enters the sidebar', async ({ page }) => {
  await installFixture(page);
  await open(page, '/chat');
  await settled(page);
  await forget(page);
  await page.getByRole('combobox', { name: 'Message kAI' }).fill('Hello');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page).toHaveURL(/chat\/.+/);
  await expect.poll(async () => (await entered(page)).length).toBeGreaterThan(0);
  // Cards may arrive inside the chat; the chat itself, which starts at the page's edge, stays.
  const edge = Math.round((await page.getByRole('main').boundingBox())!.x);
  expect((await entered(page)).filter(({ left }) => left === edge)).toEqual([]);
});

test('the chat panel slides in from the right, its content enters when the file changes, and it slides out', async ({ page }) => {
  await installFixture(page);
  await page.addInitScript(() => { for (const key of ['webSources', 'liveFiles', 'hold']) sessionStorage.setItem(`fixture.${key}`, 'on'); });
  await page.setViewportSize({ width: 1600, height: 900 });
  await open(page, '/chat');
  await page.getByRole('combobox', { name: 'Message kAI' }).fill('Hello');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  // The newest file opens by itself.
  const panel = page.getByRole('complementary', { name: 'Artifact: suppliers.json' });
  await expect(panel).toBeVisible();
  expect((await entered(page)).map(({ from }) => from)).toContain('translateX(35%)');
  await settled(page);

  await forget(page);
  await page.getByText('report.html', { exact: true }).first().click();
  await expect(page.getByRole('complementary', { name: 'Artifact: report.html' })).toBeVisible();
  const change = (await entered(page)).map(({ from }) => from);
  expect(change).toContain('translateY(16px)');
  expect(change).not.toContain('translateX(35%)');
  await settled(page);

  await page.getByRole('complementary', { name: 'Artifact: report.html' }).getByRole('button', { name: 'Close artifact panel' }).click();
  await expect(page.locator('[inert][aria-hidden="true"]').filter({ hasText: 'report.html' })).toHaveCount(1);
  await settled(page);
  await expect(page.locator('[inert][aria-hidden="true"]').filter({ hasText: 'report.html' })).toHaveCount(0);
});

test('signing in lifts the sign-in page off the app, which is ready under it', async ({ page }) => {
  await adminFixture(page, {});
  await page.goto('/#/admin/org/groups');
  await expect(page.getByRole('button', { name: 'Sign in with your browser' })).toBeVisible();
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, frames, options) {
      const animation = animate.call(this, frames, options);
      if ((frames as Keyframe[])[1].transform === 'translateY(-100%)') {
        animation.pause();
        Object.assign(window, { curtain: animation });
      }
      return animation;
    };
  });
  await page.getByRole('button', { name: 'Sign in with your browser' }).click();
  // Held at its start, the page covers the app but is already out of reach, and the app can be used.
  const curtain = page.locator('[inert]').filter({ has: page.locator('canvas') });
  await expect(curtain).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 1, name: 'Northwind' })).toBeVisible();
  await expect(page.getByRole('main')).toHaveCount(1);
  await page.evaluate(() => (window as unknown as { curtain: Animation }).curtain.play());
  await expect(curtain).toHaveCount(0);
});

test('rows follow one after another', async ({ page }) => {
  await adminFixture(page, {});
  await open(page, '/admin/org/members');
  const row = page.locator('tbody tr');
  await expect(row.nth(2)).toBeAttached();
  const delays = await row.evaluateAll((rows) => rows.slice(0, 3).map((element) => element.getAnimations()
    .filter(({ id }) => id === 'entrance').map((animation) => Number(animation.effect!.getTiming().delay))));
  expect(delays.map((each) => each.length)).toEqual([1, 1, 1]);
  expect(delays[1][0] - delays[0][0]).toBe(delays[2][0] - delays[1][0]);
  await settled(page);
});

test('nothing enters for reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await settingsFixture(page, { consent: 'granted' });
  await open(page, '/settings/profile');
  await page.getByRole('link', { name: /^Keyboard/ }).click();
  await expect(page).toHaveURL(/keyboard/);
  expect(await entered(page)).toEqual([]);
});
