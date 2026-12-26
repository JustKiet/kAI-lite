import { create } from 'zustand';

/** Transient app-frame state: the palette and which screen owns ⌘N. */
interface ShellState {
  paletteOpen: boolean;
  shortcutsOpen: boolean;
  /** A screen can take over ⌘N ("new item on this screen"); otherwise it starts a new chat. */
  newItem?: () => void;
  /**
   * A screen with work in flight (a reply streaming) registers this to ask before the person leaves it.
   * It gets the path being opened and returns true when it took over the navigation: it shows its own
   * confirmation and navigates itself if the person agrees, so the caller must not navigate.
   */
  leaveGuard?: (to: string) => boolean;
  setPaletteOpen: (open: boolean) => void;
  setShortcutsOpen: (open: boolean) => void;
  setNewItem: (handler?: () => void) => void;
  setLeaveGuard: (guard?: (to: string) => boolean) => void;
}

export const useShell = create<ShellState>((set) => ({
  paletteOpen: false,
  shortcutsOpen: false,
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),
  setNewItem: (newItem) => set({ newItem }),
  setLeaveGuard: (leaveGuard) => set({ leaveGuard }),
}));

/** True when the current screen is asking the person before leaving for `to`; the caller then skips its own navigation. */
export const leaveHeld = (to: string) => useShell.getState().leaveGuard?.(to) ?? false;
