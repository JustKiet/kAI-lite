import { expect, test, type Page } from '@playwright/test';
import { shellMessages } from '../src/shell/messages';
import { settled } from './motion';

test.use({ locale: 'en-US', viewport: { width: 1280, height: 820 } });

/** Fakes only the native sign-in commands: the screen never gets past sign-in here. */
async function open(page: Page, options: { method?: string; failure?: string; hold?: boolean } = {}) {
  await page.addInitScript(({ method, failure, hold }) => {
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(command: string) {
          if (command === 'session_access') return null;
          if (command === 'sign_in_method' && method) return method;
          if (command === 'sign_in' && hold) return new Promise(() => {});
          throw failure ?? 'unavailable';
        },
      },
    });
  }, options);
  await page.goto('/');
}

for (const [method, label] of [['google', 'Continue with Google'], ['authelia', 'Continue with Authelia'], [undefined, 'Sign in with your browser']] as const) {
  test(`names the sign-in method: ${label}`, async ({ page }) => {
    await open(page, { method });
    await expect(page.getByRole('heading', { name: 'Sign in to kAI' })).toBeVisible();
    await expect(page.getByRole('button', { name: label })).toBeVisible();
  });
}

test('sets the card beside the silk panel, with the wordmark on the silk', async ({ page }) => {
  await open(page, { method: 'google' });
  for (const width of [960, 1280, 1920, 2560]) {
    await page.setViewportSize({ width, height: 820 });
    await settled(page);
    const wordmark = (await page.getByRole('img', { name: 'kAI' }).boundingBox())!;
    const card = (await page.getByRole('main').boundingBox())!;
    const silk = (await page.locator('canvas').boundingBox())!;
    const [left, right] = [card.x - (silk.x + silk.width), width - (card.x + card.width)];
    expect(left).toBeGreaterThan(32);
    expect(silk.width / silk.height).toBeLessThan(0.85);
    expect(Math.abs(left - right)).toBeLessThan(1);
    expect(Math.abs(card.y + card.height / 2 - 410)).toBeLessThan(1);
    expect(wordmark.x + wordmark.width).toBeLessThan(silk.x + silk.width);
  }
});

test('keeps the corners round when the window is stretched after opening', async ({ page }) => {
  const clip = () => page.getByRole('main').locator('> :last-child').evaluate((card: HTMLElement) => card.style.clipPath);
  await page.setViewportSize({ width: 720, height: 520 });
  await open(page, { method: 'google' });
  expect(await clip()).toContain('path(');
  await page.setViewportSize({ width: 1280, height: 820 });
  // Beside the silk now: a new card has replaced the first.
  await expect.poll(async () => (await page.getByRole('main').boundingBox())?.x).toBeGreaterThan(640);
  expect(await clip()).toContain('path(');
});

test('lets the silk flow, and holds it still for reduced motion', async ({ page }) => {
  await open(page, { method: 'google' });
  const silk = page.locator('canvas');
  const first = await silk.screenshot();
  await expect.poll(async () => first.equals(await silk.screenshot())).toBe(false);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await expect(silk).toHaveCount(0);
});

const setSlogan = (page: Page, last: number) => page.addInitScript((value) => localStorage.setItem('kai.pitch', String(value)), last);

test('opens with the next slogan and performs lines under it, while the card stays put', async ({ page }) => {
  await page.clock.install();
  await setSlogan(page, 9);
  await open(page, { method: 'google' });
  const slogan = page.getByText('Bring your messiest question.');
  await expect(slogan).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('kai.pitch'))).toBe('0');
  await settled(page);
  const card = (await page.getByRole('main').boundingBox())!;
  expect(Math.abs(card.y + card.height / 2 - 410)).toBeLessThan(1);
  // Slogan and line share the card's edges.
  for (const text of [slogan, page.getByRole('main').locator('> p').last()]) {
    const box = (await text.boundingBox())!;
    expect([box.x, box.width]).toEqual([card.x, card.width]);
  }
  const live = page.getByRole('main').locator('p [aria-hidden] > span:last-child');
  const reaches = async (text: string) => {
    for (let i = 0; i < 400 && (await live.textContent()) !== text; i += 1) await page.clock.runFor(50);
    expect(await live.textContent()).toBe(text);
  };
  await reaches('“No idea where to start” is a fine place to start.');
  // It ends where the card ends.
  const said = (await live.locator('span').first().boundingBox())!;
  expect(Math.abs(said.x + said.width - card.x - card.width)).toBeLessThan(1);
  await reaches('Call it Steve.');
  await reaches('Call it whatever you like.');
  await reaches('It won’t sigh when you ask twice.');
  await expect(slogan).toBeVisible();
  expect(await page.getByRole('main').boundingBox()).toEqual(card);
  // A short window keeps the room for signing in.
  await page.setViewportSize({ width: 1280, height: 700 });
  await expect(slogan).toHaveCount(0);
});

test('fits every slogan and line within the card, in both languages', async ({ page }) => {
  // Reduced motion says one line and leaves it there.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await setSlogan(page, 9);
  await open(page, { method: 'google' });
  const pitches = Object.entries(shellMessages).filter(([id]) => /^gate\.(pitch|line)\./.test(id));
  expect(pitches).toHaveLength(29);
  const slogan = page.getByText('Bring your messiest question.');
  const more = page.getByText('is a fine place to start.');
  await expect(slogan).toBeVisible();
  const [line, under] = [(await slogan.elementHandle())!, (await more.elementHandle())!];
  await page.evaluate(() => document.fonts.ready);
  for (const [id, texts] of pitches) for (const text of texts) {
    const { rows, width, room } = await (/\.more$|\.line\./.test(id) ? under : line).evaluate((element, value) => {
      element.innerHTML = value.replace('<b>', '<strong style="font-weight: 700">').replace('</b>', '</strong>');
      const range = document.createRange();
      range.selectNodeContents(element);
      const tops = new Set([...range.getClientRects()].map((r) => Math.round(r.top / 10)));
      return { rows: tops.size, width: range.getBoundingClientRect().width, room: element.getBoundingClientRect().width };
    }, text);
    expect(rows, text).toBe(1);
    expect(width, text).toBeLessThanOrEqual(room);
  }
});

test('keeps sign-in usable in the smallest window', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 520 });
  await open(page, { method: 'google' });
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeInViewport({ ratio: 1 });
  await expect(page.getByText('No invitation yet?')).toBeInViewport({ ratio: 1 });
  // The wordmark leads the card, in line with the title.
  const wordmark = (await page.getByRole('main').getByRole('img', { name: 'kAI' }).boundingBox())!;
  const title = (await page.getByRole('heading').boundingBox())!;
  expect(wordmark.x).toBe(title.x);
  expect(wordmark.y + wordmark.height).toBeLessThan(title.y);
  // Its letters are shorter than the title's capitals.
  const capitals = await page.getByRole('heading').evaluate((heading) => {
    const context = document.createElement('canvas').getContext('2d')!;
    context.font = getComputedStyle(heading).font;
    return context.measureText('W').actualBoundingBoxAscent;
  });
  expect(wordmark.height).toBeLessThan(capitals);
});

test('waits for the browser without accepting a second click', async ({ page }) => {
  await open(page, { method: 'google', hold: true });
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(page.getByRole('button', { name: /Waiting for your browser/ })).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByRole('status').filter({ hasText: 'Finish signing in' })).toBeVisible();
});

test('says why sign-in failed and offers it again', async ({ page }) => {
  await open(page, { method: 'google', failure: 'no_access' });
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(page.getByRole('heading', { name: 'No access to this workspace' })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'Your account cannot access this workspace.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeEnabled();
});

/** Someone who signed in before. Records the commands the screen sends. */
async function comeBack(page: Page, resume: 'fresh' | 'expired' | 'offline') {
  await page.addInitScript((resume) => {
    const sent: string[] = [];
    Object.assign(window, {
      sent,
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(command: string, args?: { another?: boolean }) {
          if (command === 'session_access') return null;
          if (command === 'sign_in_method') return 'google';
          if (command === 'remembered_account') return 'Ada Lovelace';
          sent.push(args?.another ? `${command} another` : command);
          if (command === 'resume_session' && resume === 'expired') return null;
          if (command === 'resume_session' && resume === 'offline') throw 'unavailable';
          return new Promise(() => {});
        },
      },
    });
  }, resume);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
}
const sent = (page: Page) => page.evaluate(() => (window as unknown as { sent: string[] }).sent);

test('continues as the remembered account in one click, without the browser', async ({ page }) => {
  await comeBack(page, 'fresh');
  await page.getByRole('button', { name: 'Continue as Ada Lovelace' }).click();
  await expect(page.getByRole('button', { name: 'Signing in…' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Use another account' })).toHaveCount(0);
  expect(await sent(page)).toEqual(['resume_session']);
});

test('goes on to the browser from the same click when the session has run out', async ({ page }) => {
  await comeBack(page, 'expired');
  await page.getByRole('button', { name: 'Continue as Ada Lovelace' }).click();
  await expect(page.getByRole('button', { name: 'Waiting for your browser…' })).toBeVisible();
  expect(await sent(page)).toEqual(['resume_session', 'sign_in']);
});

test('keeps the account on offer when the server cannot be reached', async ({ page }) => {
  await comeBack(page, 'offline');
  await page.getByRole('button', { name: 'Continue as Ada Lovelace' }).click();
  await expect(page.getByRole('heading', { name: 'Couldn’t sign you in' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue as Ada Lovelace' })).toBeVisible();
  expect(await sent(page)).toEqual(['resume_session']);
});

test('lets someone else sign in through the browser', async ({ page }) => {
  await comeBack(page, 'fresh');
  await page.getByRole('button', { name: 'Use another account' }).click();
  await expect(page.getByRole('button', { name: 'Waiting for your browser…' })).toBeVisible();
  expect(await sent(page)).toEqual(['sign_in another']);
});
