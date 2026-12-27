import { expect, type Page } from '@playwright/test';

/** Everything that was arriving (src/shell/entrance.ts) has come to rest: wait for this before measuring where things are. */
export const settled = (page: Page) => expect.poll(
  () => page.evaluate(() => document.getAnimations().filter(({ id }) => id === 'entrance').length),
).toBe(0);
