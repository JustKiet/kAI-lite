/** `slip` is typed first, then taken back. */
export type Line = { text: string; slip?: string };
type Act = (live: HTMLElement, line: Line, signal: AbortSignal) => Promise<void>;

const holdMs = 4200;

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) return reject(signal.reason);
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
  signal.addEventListener('abort', stop, { once: true });
});

const letters = (text: string) => Array.from(text.normalize('NFC'));

function span(text: string, style: Partial<CSSStyleDeclaration> = {}) {
  const element = document.createElement('span');
  element.textContent = text;
  Object.assign(element.style, style);
  return element;
}

/** Typed by hand, with a cobalt cursor, a breath after each sentence and now and then a change of mind. */
const type: Act = async (live, { text, slip }, signal) => {
  const typed = span('');
  const cursor = span('', {
    display: 'inline-block', width: '0.1em', height: '1em', marginInlineStart: '0.12em', verticalAlign: '-0.14em',
    borderRadius: '1em', backgroundColor: 'var(--color-accent)',
  });
  const blink = cursor.animate({ opacity: [1, 1, 0, 0] }, { duration: 1100, iterations: Infinity, easing: 'steps(4, jump-none)' });
  live.replaceChildren(typed, cursor);
  // Solid while it moves, blinking once it rests.
  const show = (text: string[]) => { typed.textContent = text.join(''); blink.currentTime = 0; };
  const write = async (from: number, target: string[]) => {
    for (let n = from + 1; n <= target.length; n += 1) {
      show(target.slice(0, n));
      await wait(/[.,?]/.test(target[n - 1]) && n < target.length ? 380 : 38 + ((n * 37) % 45), signal);
    }
  };
  const erase = async (from: string[], to: number, pace: number) => {
    for (let n = from.length - 1; n >= to; n -= 1) {
      show(from.slice(0, n));
      await wait(pace, signal);
    }
  };
  const line = letters(text);
  let kept = 0;
  if (slip) {
    const first = letters(slip);
    await write(0, first);
    await wait(1100, signal);
    while (kept < first.length && first[kept] === line[kept]) kept += 1;
    await erase(first, kept, 55);
    await wait(350, signal);
  }
  await write(kept, line);
  await wait(holdMs, signal);
  await erase(line, 0, 18);
};

/** One span per letter, moved one after another. */
const split = (live: HTMLElement, text: string) => {
  const parts = letters(text).map((letter) => span(letter, { display: 'inline-block', whiteSpace: 'pre' }));
  live.replaceChildren(...parts);
  return parts;
};
const cascade = async (parts: HTMLElement[], frames: PropertyIndexedKeyframes, duration: number, gap: number, signal: AbortSignal) => {
  parts.forEach((part, i) => part.animate(frames, { duration, delay: i * gap, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both' }));
  await wait(duration + parts.length * gap, signal);
};
const leave: PropertyIndexedKeyframes = {
  opacity: [1, 0], transform: ['none', 'translateY(-0.6em)'], filter: ['blur(0)', 'blur(6px)'],
};

/** Letters float up out of a blur. */
const rise: Act = async (live, { text }, signal) => {
  const parts = split(live, text);
  await cascade(parts, {
    opacity: [0, 1], transform: ['translateY(0.9em) rotate(8deg)', 'none'], filter: ['blur(8px)', 'blur(0)'],
  }, 900, 30, signal);
  await wait(holdMs, signal);
  await cascade(parts, leave, 500, 12, signal);
};

/** A wave of weight runs through the line. The font is variable, so the letters really do swell. */
const swell: Act = async (live, { text }, signal) => {
  const parts = split(live, text);
  await cascade(parts, { opacity: [0, 1, 1], fontWeight: [300, 900, 400] }, 1300, 45, signal);
  await wait(holdMs, signal);
  await cascade(parts, leave, 500, 12, signal);
};

const noise = '+*/<>=~:#%&?';

/** Cobalt symbols settle into words, and dissolve again. */
const decode: Act = async (live, { text }, signal) => {
  const line = letters(text);
  const reach = 7;
  const draw = (frame: number) => {
    const settled = Math.max(0, frame - reach);
    const stirring = line.slice(settled, frame)
      .map((letter, i) => (letter === ' ' ? ' ' : noise[(frame * 7 + i * 5) % noise.length])).join('');
    live.replaceChildren(span(line.slice(0, settled).join('')), span(stirring, { color: 'var(--color-text-accent)' }));
  };
  for (let frame = 0; frame <= line.length + reach; frame += 1) { draw(frame); await wait(48, signal); }
  await wait(holdMs, signal);
  for (let frame = line.length + reach; frame >= 0; frame -= 1) { draw(frame); await wait(20, signal); }
};

const acts = [type, rise, decode, swell];

/**
 * Performs the lines on `stage` for as long as it is mounted, each act in turn. A hidden copy of the line holds its
 * place, so it starts where it will end up. The first line and any with a slip are typed.
 */
export function performLines(stage: HTMLElement, lines: Line[]) {
  const stop = new AbortController();
  const place = span('', { visibility: 'hidden' });
  const live = span('', { position: 'absolute', insetInlineStart: '0', whiteSpace: 'pre' });
  stage.replaceChildren(place, live);
  const run = async () => {
    await wait(900, stop.signal);
    // Acts are counted apart from lines, so a line comes back as a different act.
    let act = 0;
    for (let turn = 0; ; turn = (turn + 1) % lines.length) {
      const line = lines[turn];
      place.textContent = line.text;
      if (line.slip) await type(live, line, stop.signal);
      else {
        await acts[act](live, line, stop.signal);
        act = (act + 1) % acts.length;
      }
      live.replaceChildren();
      await wait(700, stop.signal);
    }
  };
  run().catch((reason) => { if (!stop.signal.aborted) throw reason; });
  return () => stop.abort();
}
