import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type ThemePreference = 'system' | 'light' | 'dark';
export type Transparency = 'default' | 'reduce';
/** Reading size of chat messages (Settings › Appearance). */
export type TextSize = 'compact' | 'default' | 'large';
/** `follow` plays animations unless the system asks to reduce motion; `reduce` always reduces it. */
export type MotionPreference = 'follow' | 'reduce';

interface Preferences {
  theme: ThemePreference;
  transparency: Transparency;
  textSize: TextSize;
  motion: MotionPreference;
  sidebarOpen: boolean;
  setTheme: (theme: ThemePreference) => void;
  setTransparency: (transparency: Transparency) => void;
  setTextSize: (textSize: TextSize) => void;
  setMotion: (motion: MotionPreference) => void;
  setSidebarOpen: (open: boolean) => void;
}

const legacyTheme = (() => {
  try {
    const value = localStorage.getItem('kai.theme');
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch {
    return 'system';
  }
})();

export const usePreferences = create<Preferences>()(persist((set) => ({
  theme: legacyTheme,
  transparency: 'default',
  textSize: 'default',
  motion: 'follow',
  sidebarOpen: true,
  setTheme: (theme) => set({ theme }),
  setTransparency: (transparency) => set({ transparency }),
  setTextSize: (textSize) => set({ textSize }),
  setMotion: (motion) => set({ motion }),
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
}), { name: 'kai.preferences', version: 1 }));

const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)');

export type ThemeMode = 'light' | 'dark';

/**
 * The appearance preference as the mode Astryx's <Theme> draws in. "System" follows the operating system and keeps
 * following it while the app is open. The mode is always `light` or `dark`, never "system", so <html data-theme> is
 * always written: Astryx's own CSS and the legacy tokens both read it.
 */
export function useThemeMode(): ThemeMode {
  const theme = usePreferences((state) => state.theme);
  const [systemDark, setSystemDark] = useState(() => darkQuery().matches);

  useEffect(() => {
    const media = darkQuery();
    const update = () => setSystemDark(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  return theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;
}

/**
 * Writes the device-local appearance choices that CSS reads to <html>. The colour mode is not one of them: Astryx's
 * <Theme mode={useThemeMode()}> writes `data-theme`.
 */
export function useApplyPreferences() {
  const transparency = usePreferences((state) => state.transparency);

  useEffect(() => {
    document.documentElement.dataset.transparency = transparency;
  }, [transparency]);

  const textSize = usePreferences((state) => state.textSize);
  const motion = usePreferences((state) => state.motion);
  useEffect(() => {
    document.documentElement.dataset.textSize = textSize;
  }, [textSize]);
  useEffect(() => {
    document.documentElement.dataset.motion = motion;
  }, [motion]);
}

export const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent);

/** The platform's command key as a keycap label. */
export const modKey = isMac ? '⌘' : 'Ctrl';

export const isMod = (event: KeyboardEvent) => (isMac ? event.metaKey : event.ctrlKey) && !event.altKey;
