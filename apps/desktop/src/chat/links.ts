import { invoke } from '@tauri-apps/api/core';

export function externalUrl(value?: string | null) {
  if (!value) return;
  try {
    const url = new URL(value);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url.href;
  } catch {
    // A citation can contain a document identifier instead of a URL.
  }
}

export async function openExternal(url: string) {
  const target = externalUrl(url);
  if (!target) throw new Error('Invalid link');
  await invoke('open_external', { url: target });
}
