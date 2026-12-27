import { readFileSync } from 'node:fs';
import { fetch as desktopFetch } from '@tauri-apps/plugin-http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { storageRequest } from './client';

vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));

// Node provides this global, but the installed type libraries do not declare it.
const { URLPattern } = globalThis as unknown as {
  URLPattern: new (pattern: string) => { test(url: string): boolean };
};

const standalone = ['knowledge', 'conversation-artifacts', 'agent-skills'];
const hosted = standalone.map((bucket) => `kai-${bucket}`);
const urls = (origin: string, buckets: string[]) =>
  buckets.map((bucket) => `${origin}/${bucket}/folder/file.pdf?X-Amz-Signature=abc`);

const accepted = [
  ...urls('http://localhost:8333', standalone),
  ...urls('http://127.0.0.1:8333', standalone),
  ...urls('http://127.0.0.1:8334', hosted),
];
const rejected = [
  // Mixed port and bucket pairs
  ...urls('http://localhost:8333', hosted),
  ...urls('http://127.0.0.1:8333', hosted),
  ...urls('http://127.0.0.1:8334', standalone),
  // Hosted URLs are only signed for 127.0.0.1
  ...urls('http://localhost:8334', hosted),
  ...urls('http://127.0.0.1:8335', [...standalone, ...hosted]),
  ...urls('http://127.0.0.1', [...standalone, ...hosted]),
  ...urls('https://127.0.0.1:8334', hosted),
  ...urls('http://storage.example:8334', hosted),
  ...urls('http://127.0.0.1:8334', ['kai-other', 'kai-knowledge-copy']),
  'http://127.0.0.1:8334/kai-knowledge/../knowledge/file.pdf',
];

describe('object storage requests', () => {
  beforeEach(() => {
    vi.mocked(desktopFetch).mockReset().mockImplementation(async () => new Response());
  });

  it.each(accepted)('sends %s', async (url) => {
    await storageRequest(url, { method: 'PUT' });
    expect(desktopFetch).toHaveBeenCalledExactlyOnceWith(url, { method: 'PUT', maxRedirections: 0 });
  });

  it.each([
    ...rejected,
    'http://127.0.0.1:8334/kai-knowledge',
    'http://user:pass@127.0.0.1:8334/kai-knowledge/file.pdf',
  ])('refuses %s', async (url) => {
    await expect(storageRequest(url, {})).rejects.toThrow('Unexpected object storage endpoint');
    expect(desktopFetch).not.toHaveBeenCalled();
  });
});

describe('desktop HTTP capability', () => {
  const file = new URL('../../src-tauri/capabilities/default.json', import.meta.url);
  const { permissions } = JSON.parse(readFileSync(file, 'utf8')) as {
    permissions: (string | { identifier: string; allow: { url: string }[] })[];
  };
  const patterns = permissions.flatMap((entry) => (typeof entry === 'string' ? [] : entry.allow.map(({ url }) => url)));

  it('lists only the exact storage routes', () => {
    const platformApi = /^http:\/\/127\.0\.0\.1:800[0-5]\//;
    expect(patterns.filter((url) => !platformApi.test(url)).sort()).toEqual([
      ...standalone.map((bucket) => `http://localhost:8333/${bucket}/**`),
      ...standalone.map((bucket) => `http://127.0.0.1:8333/${bucket}/**`),
      ...hosted.map((bucket) => `http://127.0.0.1:8334/${bucket}/**`),
    ].sort());
  });

  const allows = (url: string) => patterns.some((pattern) => new URLPattern(pattern).test(url));
  it.each(accepted)('allows %s', (url) => expect(allows(url)).toBe(true));
  it.each(rejected)('blocks %s', (url) => expect(allows(url)).toBe(false));
});
