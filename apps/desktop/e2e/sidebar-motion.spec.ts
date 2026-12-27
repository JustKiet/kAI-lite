import { expect, test, type Page } from '@playwright/test';
import { documentsFixture } from './documents-fixture';
import { settled } from './motion';

type Frame = { side: number; left: number; right: number };

/** Records where the sidebar ends and where the page begins and ends, on every frame until `stop`. */
async function record(page: Page) {
  await page.evaluate(() => {
    const frames: Frame[] = [];
    Object.assign(window, { frames, recording: true });
    const tick = () => {
      const side = document.querySelector('.astryx-app-shell-sidenav')!.getBoundingClientRect();
      const main = document.querySelector('[role=main], main')!.getBoundingClientRect();
      frames.push({ side: side.right, left: main.left, right: main.right });
      if ((window as unknown as { recording: boolean }).recording) requestAnimationFrame(tick);
    };
    tick();
  });
  return () => page.evaluate(() => {
    Object.assign(window, { recording: false });
    return (window as unknown as { frames: Frame[] }).frames;
  });
}

const attached = (frames: Frame[]) => {
  for (const { side, left, right } of frames) {
    expect(Math.abs(left - side)).toBeLessThan(1.5);
    expect(Math.abs(right - 1400)).toBeLessThan(1.5);
  }
};

const reaches = (page: Page, width: number) =>
  expect.poll(() => page.locator('.astryx-app-shell-sidenav').evaluate((side) => side.getBoundingClientRect().width)).toBe(width);

test.beforeEach(async ({ page }) => {
  await documentsFixture(page, {});
  await page.setViewportSize({ width: 1400, height: 760 });
  await page.goto('/#/documents');
  await page.getByRole('button', { name: 'Sign in with your browser' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Documents' })).toBeVisible();
  await settled(page);
});

test('the page stretches and shrinks with the sidebar, attached to it all the way', async ({ page }) => {
  // Held as it starts, so it can be measured at set moments however fast the computer draws.
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, frames, options) {
      const animation = animate.call(this, frames, options);
      if (typeof options === 'object' && options.id === 'sidebar') animation.pause();
      return animation;
    };
  });
  const at = (time: number) => page.evaluate((ms) => {
    for (const animation of document.getAnimations()) if (animation.id === 'sidebar') animation.currentTime = ms;
    const side = document.querySelector('.astryx-app-shell-sidenav')!.getBoundingClientRect();
    const main = document.querySelector('[role=main], main')!.getBoundingClientRect();
    return { side: side.right, left: main.left, right: main.right };
  }, time);
  for (const [name, next, from, to] of [['Collapse sidebar', 'Show sidebar', 288, 48], ['Show sidebar', 'Collapse sidebar', 48, 288]] as const) {
    await page.getByRole('button', { name }).click();
    await expect(page.getByRole('button', { name: next })).toBeVisible();
    const frames: Frame[] = [];
    for (const time of [0, 100, 200, 300, 400]) frames.push(await at(time));
    attached(frames);
    expect(frames[0]!.side).toBe(from);
    for (const [index, { side }] of frames.slice(1).entries()) {
      expect(Math.abs(side - to)).toBeLessThan(Math.abs(frames[index]!.side - to));
      expect(side).not.toBe(to);
    }
    await page.evaluate(() => { for (const animation of document.getAnimations()) if (animation.id === 'sidebar') animation.finish(); });
    await reaches(page, to);
    await expect(page.locator('.astryx-side-nav')).toHaveCount(1);
  }
});

test('turning back halfway carries on from where the sidebar is', async ({ page }) => {
  const stop = await record(page);
  await page.keyboard.press('Control+\\');
  await page.waitForFunction(() => document.querySelector('.astryx-app-shell-sidenav')!.getBoundingClientRect().width < 200);
  await page.keyboard.press('Control+\\');
  await reaches(page, 288);
  const frames = await stop();
  attached(frames);
  expect(frames.at(-1)!.side).toBe(288);
  const low = Math.min(...frames.map(({ side }) => side));
  expect(low).toBeGreaterThan(48);
  await expect(page.locator('.astryx-side-nav')).toHaveCount(1);
});

test('with reduced motion the sidebar changes at once', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const stop = await record(page);
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(page.getByRole('button', { name: 'Show sidebar' })).toBeVisible();
  const frames = await stop();
  expect(frames.every(({ side }) => side === 288 || side === 48)).toBe(true);
});
