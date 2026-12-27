import { expect, test, type Page } from '@playwright/test';
import { adminFixture } from './admin-fixture';
import { settled } from './motion';

const primary = (page: Page) => page.locator('.astryx-button[data-variant="primary"]');
const flow = (page: Page) => primary(page).first().evaluate((button) => {
  const style = getComputedStyle(button);
  return { state: style.animationPlayState, at: style.backgroundPosition };
});

async function open(page: Page) {
  await adminFixture(page, {});
  await page.goto('/#/admin/org/groups');
  await page.getByRole('button', { name: 'Sign in with your browser' }).click();
  await expect(primary(page).first()).toBeVisible();
}

test('lets the silk flow while the pointer is on a primary button, and rest when it leaves', async ({ page }) => {
  await open(page);
  const rest = await flow(page);
  expect(rest.state).toBe('paused');
  await primary(page).first().hover();
  await expect.poll(async () => (await flow(page)).at).not.toBe(rest.at);
  await page.mouse.move(0, 0);
  await expect.poll(async () => (await flow(page)).state).toBe('paused');
  const stopped = await flow(page);
  expect(stopped.at).not.toBe(rest.at);
  await page.waitForTimeout(200);
  expect(await flow(page)).toEqual(stopped);
});

test('keeps white labels readable on every fold of the silk', async ({ page }) => {
  await open(page);
  const contrasts = await primary(page).first().evaluate((button) => {
    const style = getComputedStyle(button);
    const luminance = (color: string) => {
      const [r, g, b] = color.match(/[\d.]+/g)!.map((n) => Number(n) / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    return style.backgroundImage.match(/rgb\([^)]*\)/g)!.map((stop) => (luminance(style.color) + 0.05) / (luminance(stop) + 0.05));
  });
  expect(contrasts.length).toBeGreaterThan(3);
  expect(Math.min(...contrasts)).toBeGreaterThanOrEqual(4.5);
});

test('keeps the silk still for reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await primary(page).first().hover();
  expect((await flow(page)).state).toBe('paused');
});

test('wears the silk faded and still when disabled, and flowing when busy', async ({ page }) => {
  await open(page);
  const button = primary(page).first();
  const silk = () => button.evaluate((element) => getComputedStyle(element).backgroundImage);
  const enabled = await silk();
  await button.evaluate((element) => element.setAttribute('aria-disabled', 'true'));
  await button.hover();
  expect(await silk()).toBe(enabled);
  expect((await flow(page)).state).toBe('paused');
  await button.evaluate((element) => element.setAttribute('aria-busy', 'true'));
  await page.mouse.move(0, 0);
  expect((await flow(page)).state).toBe('running');
});

test('grows its edge under the pointer without resizing the label, and not when disabled', async ({ page }) => {
  await open(page);
  await settled(page);
  const button = primary(page).last();
  const look = () => button.evaluate((element) => {
    const label = document.createRange();
    label.selectNodeContents(element);
    return { edge: getComputedStyle(element).boxShadow, label: label.getBoundingClientRect().width };
  });
  const rest = await look();
  await button.hover();
  await expect.poll(async () => (await look()).edge).toContain('0px 0px 0px 3px');
  expect((await look()).label).toBe(rest.label);
  await button.evaluate((element) => element.setAttribute('aria-disabled', 'true'));
  await expect.poll(async () => (await look()).edge).not.toContain('3px');
});
