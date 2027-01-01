import { useLayoutEffect, useRef } from 'react';
import { reducedMotion } from '../brand/motion';

/**
 * How things arrive. Pages rise into place, side panels slide in from their side, and rows and cards follow one after
 * another. All of it moves at one speed, whether it was there at once or had to load. Everything is usable from the
 * first frame: nothing waits for the animation.
 */
const name = 'entrance';
export const timing = { id: name, duration: 550, easing: 'cubic-bezier(0.3, 0.1, 0.2, 1)', fill: 'backwards' } as const;

/** Each row starts this much after the one before it. Past the last step, the rest come together. */
const step = 30;
const steps = 12;

const sidePanel = '.astryx-layout-panel';
const placeholder = '.astryx-skeleton';
// A region replacing its own placeholders fades as a unit. Keep its rows anchored.
const inPlace = '[data-arrival="in-place"]';
const item = 'li, tbody tr, .astryx-side-nav-item, .astryx-clickable-card';
/** Menus and dialogs have their own entrance, and the lists and tables in a reply are text that is being written. */
const notItem = ':is([popover], dialog, [role="menu"], [role="listbox"]) *, article :is(li, tr)';

const from = (element: Element, transform: string, delay = 0) =>
  element.animate([{ opacity: 0, transform }, { opacity: 1, transform: 'none' }], { ...timing, delay });
const rise = (element: Element, delay?: number) => from(element, 'translateY(16px)', delay);
const slide = (panel: Element, side: 'start' | 'end') => from(panel, `translateX(${side === 'start' ? '-35%' : '35%'})`);

/** What moves in `element` already starts over, so that nothing is moved twice. */
function settle(element: Element) {
  for (const running of element.getAnimations({ subtree: true })) if (running.id === name) running.cancel();
}

/** The rows and cards in `roots`, in order. A card in a row moves with the row. */
function enterItems(roots: Element[]) {
  const found = roots.flatMap((root) => [...(root.matches(item) ? [root] : []), ...root.querySelectorAll(item)])
    .filter((element) => !element.matches(notItem) && !element.closest(inPlace));
  const all = new Set(found);
  const within = (element: Element) => {
    for (let node = element.parentElement; node; node = node.parentElement) if (all.has(node)) return true;
    return false;
  };
  [...all].filter((element) => !within(element)).forEach((element, index) => {
    settle(element);
    rise(element, Math.min(index, steps) * step);
  });
}

function enter(element: Element) {
  if (reducedMotion()) return;
  settle(element);
  rise(element);
  enterItems([element]);
}

/** A page with a side panel: the panel slides in from its side while everything around it rises into place. */
function enterPage(page: HTMLElement) {
  const panel = page.querySelector(sidePanel);
  if (!panel) { enter(page); return; }
  if (reducedMotion()) return;
  settle(page);
  // The panel comes out from behind the app's sidebar, not over it.
  page.animate([{ clipPath: 'inset(0)' }, { clipPath: 'inset(0)' }], { duration: timing.duration });
  slide(panel, 'start');
  for (let node = panel; node !== page && node.parentElement; node = node.parentElement) {
    for (const beside of node.parentElement.children) if (beside !== node) rise(beside);
  }
  enterItems([page]);
}

const holdsPlaceholder = (node: Node) => node instanceof Element && (node.matches(placeholder) || node.querySelector(placeholder) !== null);

/** What was fetched after the page appeared: a late side panel, what replaces a placeholder, and new rows and cards. */
function enterArrivals(changes: MutationRecord[]) {
  if (reducedMotion()) return;
  // A row that only moved to another place was here already.
  const gone = new Set(changes.flatMap((change) => [...change.removedNodes]));
  const arrived = changes.flatMap(({ target, addedNodes }) => [...addedNodes].map((node) => ({ node, target })))
    .filter((change): change is { node: Element; target: Node } => change.node instanceof Element && change.node.isConnected && !gone.has(change.node));
  const loaded = new Set(changes.filter((change) => [...change.removedNodes].some(holdsPlaceholder)).map((change) => change.target));
  for (const { node, target } of arrived) {
    if (node.matches(sidePanel) && !node.previousElementSibling) slide(node, 'start');
    else if (loaded.has(target) && !node.closest(inPlace) && !holdsPlaceholder(node) && !node.matches(item)) rise(node);
  }
  enterItems([...new Set(arrived.map(({ node }) => node))]);
}

function watch(element: Element) {
  const arrivals = new MutationObserver(enterArrivals);
  arrivals.observe(element, { childList: true, subtree: true });
  return () => arrivals.disconnect();
}

/**
 * React takes a closed panel off the page at once, so what slides out is a picture of it: a copy that cannot be used or
 * read aloud, over the page that has already taken the room back.
 */
function slideOut(panel: HTMLElement) {
  // Measured with its replacement already beside it (a document's facts), which may have pushed it from the window's edge.
  const { top, width, height } = panel.getBoundingClientRect();
  if (reducedMotion() || !width || !height) return;
  const copy = panel.cloneNode(true) as HTMLElement;
  const scrolled = [...panel.querySelectorAll('*')].map((element) => element.scrollTop);
  const theme = panel.closest('[data-astryx-theme]') ?? document.body;
  // Only once it is really gone: React also calls this when it merely checks the ref.
  queueMicrotask(() => {
    if (panel.isConnected) return;
    copy.inert = true;
    copy.ariaHidden = 'true';
    copy.removeAttribute('id');
    copy.querySelectorAll('[id]').forEach((element) => element.removeAttribute('id'));
    // A page shown in a frame would load again: it leaves as a blank sheet.
    copy.querySelectorAll('iframe').forEach((frame) => { frame.removeAttribute('src'); frame.removeAttribute('srcdoc'); });
    Object.assign(copy.style, {
      position: 'fixed', right: '0', top: `${top}px`, width: `${width}px`, height: `${height}px`,
      background: 'var(--color-background-surface)', pointerEvents: 'none',
    });
    // Entrances inside it would play again.
    copy.querySelectorAll<HTMLElement | SVGElement>('*').forEach((element) => { element.style.animation = 'none'; });
    theme.append(copy);
    if (copy.querySelectorAll('*').length === scrolled.length) {
      [...copy.querySelectorAll('*')].forEach((element, index) => { if (scrolled[index]) element.scrollTop = scrolled[index]; });
    }
    // Solid all the way out: fading, its text would mix with the page's.
    const leaving = copy.animate([{ transform: 'none' }, { transform: 'translateX(100%)' }], timing);
    leaving.onfinish = () => copy.remove();
    leaving.oncancel = () => copy.remove();
  });
}

/** A `ref` for a panel at the end of a page: it slides in when it opens and out when it closes, and what loads in it enters. */
export function endPanel(panel: HTMLElement | null) {
  if (!panel) return undefined;
  if (!reducedMotion()) slide(panel, 'end');
  const stop = watch(panel);
  return () => {
    stop();
    slideOut(panel);
  };
}

/** The sign-in page: its silk slides in from the left, then the wordmark on it and the card beside it rise into place. */
export function enterSignIn({ silk, wordmark, card }: Record<'silk' | 'wordmark' | 'card', Element | null>) {
  if (reducedMotion()) return;
  for (const part of [silk, wordmark, card]) if (part) settle(part);
  if (silk) slide(silk, 'start');
  if (card) rise(card, 120);
  if (wordmark) rise(wordmark, 240);
}

/** The sign-in page lifts away like a curtain, off the app that is already there. Calls `done` once it is gone. */
export function liftAway(page: Element, done: () => void) {
  if (reducedMotion()) { done(); return undefined; }
  const lift = page.animate([{ transform: 'none' }, { transform: 'translateY(-100%)' }],
    { ...timing, duration: 800, easing: 'cubic-bezier(0.6, 0, 0.2, 1)', fill: 'forwards' });
  lift.onfinish = done;
  return () => { lift.onfinish = null; lift.cancel(); };
}

/** For a page: it enters when it appears, and so does what loads in it later. */
export function usePageEntrance<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    if (!ref.current) return undefined;
    enterPage(ref.current);
    return watch(ref.current);
  }, []);
  return ref;
}

/** For what is always there, such as the sidebar: only what loads in it later enters. */
export function useArrivals<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => (ref.current ? watch(ref.current) : undefined), []);
  return ref;
}

/**
 * For the part of a page that changes while the rest stays: its element enters when `key` changes, but not when it first
 * appears, because the page brings it in. `moved` is false when the change is not the person going somewhere.
 */
export function useEntrance<T extends HTMLElement>(key: string, moved = true) {
  const ref = useRef<T>(null);
  const last = useRef(key);
  useLayoutEffect(() => {
    if (last.current === key) return;
    last.current = key;
    if (moved && ref.current) enter(ref.current);
  }, [key, moved]);
  return ref;
}
