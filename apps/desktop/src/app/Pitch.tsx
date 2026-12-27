import { Text } from '@astryxdesign/core/Text';
import { useEffect, useRef, type CSSProperties } from 'react';
import { useIntl } from 'react-intl';
import { reducedMotion } from '../brand/motion';
import { performLines } from './performLines';

/** Each has a `gate.pitch.<name>` line and a `.more` line under it. */
const pitches = ['messy', 'tabs', 'you', 'smallTalk', 'outLoud', 'blankPage', 'silly', 'late', 'again', 'thread'];
const lines = ['name', 'sigh', 'typos', 'manners', 'mondays', 'snacks', 'even'];
const slips = ['name', 'mondays'];

/** The next slogan each time the app opens, and the same one until it closes. */
const storageKey = 'kai.pitch';
let opened: string | undefined;
function slogan() {
  if (!opened) {
    const last = Number(localStorage.getItem(storageKey) ?? Math.floor(Math.random() * pitches.length));
    const next = (last + 1) % pitches.length || 0;
    localStorage.setItem(storageKey, String(next));
    opened = pitches[next];
  }
  return opened;
}

/**
 * A call above the card, from its left edge, and a response below it, to its right edge. Neither is wider than the card,
 * and both hang from it, so it stays centred.
 */
const lineStyle: CSSProperties = { position: 'absolute', insetInline: 0, whiteSpace: 'nowrap' };
const callStyle = {
  ...lineStyle, bottom: 'calc(100% + clamp(28px, 2.9vw, 64px))', fontWeight: 300, letterSpacing: '-0.02em',
  // Sized by the card's width, so the longest slogan just fills it.
  '--text-display-1-size': 'calc(100cqi / 13)', '--text-display-1-leading': 1.15,
} as CSSProperties;
const responseStyle = {
  ...lineStyle, top: 'calc(100% + clamp(24px, 2.5vw, 56px))', textAlign: 'end',
  '--text-body-size': 'clamp(20px, 1.6vw, 34px)',
} as CSSProperties;
const stageStyle: CSSProperties = { display: 'inline-block', position: 'relative' };

/** Something to spark interest around the sign-in card: a slogan that holds still, and a line under it that does not. */
export function Pitch() {
  const intl = useIntl();
  const id = `gate.pitch.${slogan()}`;
  const comeback = intl.formatMessage({ id: `${id}.more` });
  const stage = useRef<HTMLSpanElement>(null);
  const still = reducedMotion();
  useEffect(() => {
    if (still || !stage.current) return;
    return performLines(stage.current, [{ text: comeback }, ...lines.map((name) => ({
      text: intl.formatMessage({ id: `gate.line.${name}` }),
      slip: slips.includes(name) ? intl.formatMessage({ id: `gate.line.${name}.slip` }) : undefined,
    }))]);
  }, [intl, comeback, still]);
  return (
    <>
      <Text type="display-1" as="p" style={callStyle}>
        {intl.formatMessage({ id }, { b: (punch) => <strong key="punch" style={{ fontWeight: 700 }}>{punch}</strong> })}
      </Text>
      <Text color="secondary" as="p" style={responseStyle}>
        {still ? comeback : <span ref={stage} aria-hidden="true" style={stageStyle} />}
      </Text>
    </>
  );
}
