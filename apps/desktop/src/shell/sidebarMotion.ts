import { useEffect, useLayoutEffect, useRef } from 'react';
import { reducedMotion } from '../brand/motion';
import { timing } from './entrance';
import { usePreferences } from './preferences';

const panel = () => document.querySelector<HTMLElement>('.astryx-app-shell-sidenav');
const token = '--duration-medium';

/** A still picture of the sidebar as it is, to fade out over the new one. */
function picture(nav: HTMLElement) {
  const copy = nav.cloneNode(true) as HTMLElement;
  for (const element of [copy, ...copy.querySelectorAll('[id]')]) element.removeAttribute('id');
  copy.inert = true;
  copy.setAttribute('aria-hidden', 'true');
  Object.assign(copy.style, {
    position: 'absolute', insetBlock: '0', insetInlineStart: '0', width: `${nav.offsetWidth}px`, minWidth: `${nav.offsetWidth}px`,
    pointerEvents: 'none',
  });
  const from = nav.querySelectorAll('*');
  const scrolled = [...copy.querySelectorAll('*')].flatMap((element, index) => (from[index]?.scrollTop ? [[element, from[index].scrollTop] as const] : []));
  return { copy, scroll: () => { for (const [element, top] of scrolled) element.scrollTop = top; } };
}

/**
 * Collapsing or showing the sidebar changes its real width, so the page beside it stretches and shrinks with it.
 * Astryx would set the page to its final width at once and slide it under a fading copy. It skips that where its duration is zero.
 */
export function useSidebarMotion() {
  const open = usePreferences((state) => state.sidebarOpen);
  const before = useRef<{ width: number } & ReturnType<typeof picture>>(undefined);
  const stop = useRef<() => void>(undefined);
  // Runs as the preference changes, before React draws it. Midway through a change, the width is where it has got to.
  useEffect(() => usePreferences.subscribe((state, last) => {
    const side = panel();
    const nav = side?.querySelector<HTMLElement>('.astryx-side-nav');
    if (state.sidebarOpen === last.sidebarOpen || !side || !nav || reducedMotion()) return;
    before.current = { width: side.getBoundingClientRect().width, ...picture(nav) };
    document.documentElement.style.setProperty(token, '0s', 'important');
    for (const theme of document.querySelectorAll<HTMLElement>('[data-astryx-theme]')) theme.style.setProperty(token, '0s', 'important');
  }), []);
  useLayoutEffect(() => {
    const start = before.current;
    before.current = undefined;
    if (!start) return;
    document.documentElement.style.removeProperty(token);
    for (const theme of document.querySelectorAll<HTMLElement>('[data-astryx-theme]')) theme.style.removeProperty(token);
    stop.current?.();
    const side = panel();
    const nav = side?.querySelector<HTMLElement>('.astryx-side-nav');
    if (!side || !nav) return;
    const width = side.getBoundingClientRect().width;
    const options = { ...timing, id: 'sidebar' };
    const clip = { minWidth: '0', maxWidth: 'none', flexShrink: '0', overflow: 'clip' };
    // The sidebar's own content keeps its final width, so nothing in it wraps on the way.
    const inner = { minWidth: `${nav.offsetWidth}px` };
    if (getComputedStyle(side).position === 'static') side.style.position = 'relative';
    side.append(start.copy);
    start.scroll();
    const animations = [
      side.animate([{ width: `${start.width}px`, ...clip }, { width: `${width}px`, ...clip }], options),
      nav.animate([inner, inner], options),
      start.copy.animate([{ opacity: 1 }, { opacity: 0 }], { ...options, duration: timing.duration * 0.5, fill: 'both' }),
    ];
    stop.current = () => { for (const animation of animations) animation.cancel(); start.copy.remove(); };
    animations[2]!.onfinish = () => start.copy.remove();
  }, [open]);
}
