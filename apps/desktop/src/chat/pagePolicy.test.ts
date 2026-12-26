import { describe, expect, it } from 'vitest';
import { pagePolicy, withPagePolicy } from './pagePolicy';

const meta = `<meta http-equiv="Content-Security-Policy" content="${pagePolicy}">`;

describe('withPagePolicy', () => {
  it('puts the policy right after a leading doctype', () => {
    expect(withPagePolicy('<!DOCTYPE html><html><head><title>A</title></head><body>B</body></html>'))
      .toBe(`<!DOCTYPE html>${meta}<html><head><title>A</title></head><body>B</body></html>`);
  });

  it('starts a page without a doctype with one, then the policy', () => {
    expect(withPagePolicy('<p>Hello</p>')).toBe(`<!doctype html>${meta}<p>Hello</p>`);
  });

  it('is not fooled by a head tag hidden in a comment', () => {
    const page = '<!-- <head> --><html><head><script src="https://outside.example/x.js"></script></head></html>';
    const result = withPagePolicy(page);
    expect(result.indexOf(meta)).toBeLessThan(result.indexOf('<!--'));
  });

  it('allows nothing from elsewhere: only inline styles and data images', () => {
    expect(pagePolicy).toContain("default-src 'none'");
    expect(pagePolicy).not.toMatch(/https?:|\*|'self'|script-src/);
  });
});
