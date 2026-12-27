import {defineTheme} from '@astryxdesign/core/theme';
import {neutralPalettes, neutralTheme} from '@astryxdesign/theme-neutral';
import { cobalt } from '../brand/cobalt';

const {blue, white} = neutralPalettes;
const withAlpha = (color: string, alpha: string) => `${color}${alpha}`;

/**
 * Type on a 4px grid (2026-12-26, user request: "standardize on the 4x font-size pattern, 8 12 16 20"). Astryx's
 * neutral scale is geometric (14px base, ratio 1.2: 6, 7, 8, 10, 12, 14, 17, 20, 24, 29, 35, 42). Every step is
 * pinned to a multiple of 4 here, and each role's leading is set so its line height lands on the grid too.
 * Body text becomes 16/24. Sizes are in rem (1rem = 16px).
 */
const typeOnFourGrid = {
  '--font-size-4xs': '0.5rem', // 8
  '--font-size-3xs': '0.5rem', // 8
  '--font-size-2xs': '0.5rem', // 8
  '--font-size-xs': '0.75rem', // 12
  '--font-size-sm': '0.75rem', // 12
  '--font-size-base': '1rem', // 16
  '--font-size-lg': '1.25rem', // 20
  '--font-size-xl': '1.5rem', // 24
  '--font-size-2xl': '1.75rem', // 28
  '--font-size-3xl': '2rem', // 32
  '--font-size-4xl': '2.25rem', // 36
  '--font-size-5xl': '2.5rem', // 40
  // Leading = line height / size, each line height a multiple of 4.
  '--text-heading-1-leading': '1.2857', // 28/36
  '--text-heading-2-leading': '1.3333', // 24/32
  '--text-heading-3-leading': '1.4', // 20/28
  '--text-heading-4-leading': '1.5', // 16/24
  '--text-heading-5-leading': '1.6667', // 12/20
  '--text-heading-6-leading': '1.6667', // 12/20
  '--text-body-leading': '1.5', // 16/24
  '--text-large-leading': '1.4', // 20/28
  // Labels (buttons, inputs, menu items) sit in 16px control rows: 20px keeps the overflow Astryx designed for (4px).
  '--text-label-leading': '1.25', // 16/20
  '--text-code-leading': '1.5', // 16/24
  '--text-supporting-leading': '1.6667', // 12/20
  '--text-display-1-leading': '1.2', // 40/48
  '--text-display-2-leading': '1.2222', // 36/44
  '--text-display-3-leading': '1.25', // 32/40
} as const;

/**
 * Spacing on an 8-point grid with 4-point half steps (2026-12-26, user request). Astryx's spacing steps are 4px
 * apart, plus 2px and 6px half steps. The rule here: below 16px, multiples of 4 (4, 8, 12); from 16px up,
 * multiples of 8. So the 2px and 6px steps become 4px and 8px, and the odd large steps (20, 28, 36, 44) move up to
 * the next multiple of 8. Astryx's own components use these tokens, so the rule reaches every component. App code
 * keeps to the same steps: spacing props use 1, 2, 3, 4, 6, 8, 10, 12, and fixed sizes above 16px are multiples of 8.
 */
const spaceOnEightGrid = {
  '--spacing-0-5': '0.25rem', // 2 -> 4
  '--spacing-1-5': '0.5rem', // 6 -> 8
  '--spacing-5': '1.5rem', // 20 -> 24
  '--spacing-7': '2rem', // 28 -> 32
  '--spacing-9': '2.5rem', // 36 -> 40
  '--spacing-11': '3rem', // 44 -> 48
  // Control heights (buttons, inputs, selects) on the same grid, and tall enough for 16px text (2026-12-26, user:
  // buttons looked too skinny). Astryx's are 28, 32 and 36.
  '--size-element-sm': '2rem', // 32
  '--size-element-md': '2.5rem', // 40
  '--size-element-lg': '3rem', // 48
} as const;

/**
 * The sign-in silk as a fill for primary buttons: deep and bright folds of cobalt three times as wide as the button, and
 * a glow along its lower edge. Both flow (`silk-flow` in app.css) for as long as the pointer rests on the button or
 * the button is busy, and stop where they are after. White text keeps 4.5:1 on the lightest fold; the brighter glow stays below it.
 */
const { fold, base, sheen, glow } = cobalt.button;
const silkFill = {
  backgroundImage: [
    `radial-gradient(ellipse 22% 42% at 50% 112%, ${glow}, transparent)`,
    `linear-gradient(115deg, ${sheen} 0%, ${base} 14%, ${fold} 30%, ${sheen} 46%, ${base} 54%, ${fold} 70%, ${sheen} 86%, ${fold} 100%)`,
  ].join(', '),
  backgroundSize: '300% 100%',
  animation: 'silk-flow 2.4s ease-in-out infinite alternate paused',
};

/**
 * A button's edge springs out around its label under the pointer, in the button's own colour, and snaps back when
 * pressed. The label never changes size. Joined buttons and a button whose menu is open keep their edge.
 */
const canGrow = ':not([aria-disabled="true"], [aria-haspopup][aria-expanded="true"], [role="group"] *)';
const edge = (color: string) => ({
  [`${canGrow}:hover`]: { boxShadow: `0 0 0 3px ${color}` },
  [`${canGrow}:active`]: { boxShadow: `0 0 0 0 ${color}`, transitionDuration: '0.12s' },
});

/**
 * The kAI Desktop theme: Astryx's neutral theme with a cobalt accent for vibrance (2026-12-21). The accent drives
 * primary buttons, focus rings, accent text and icons, and accent-tinted highlights; everything else stays neutral.
 * Fills use stops that keep white text at 4.5:1 or better: blue.light[40] is about 6.4:1, and blue.light[50] in
 * dark is about 4.6:1. Accent text and icons in dark use a lighter stop for contrast on the dark ground.
 *
 * Every token or component rule added here is a design decision. List it in `.idea/progress/astryx-foundation.md`
 * ("Theme: kaiTheme") and rebuild with `npx astryx theme build src/theme/kaiTheme.ts`.
 */
export const kaiTheme = defineTheme({
  name: 'kai',
  extends: neutralTheme,
  // Unhurried, like macOS (user, 2026-12-28: "stuffs are too fast"): 1.4 times the neutral theme's 125 and 300ms. The
  // time overlays stay mounted for their exit follows it (`tempo` in shell/exit.ts).
  motion: { fast: 175, medium: 420, slow: 975, ratio: 0.75 },
  tokens: {
    '--color-accent': [blue.light[40], blue.light[50]],
    '--color-accent-muted': [withAlpha(blue.light[50], '1F'), withAlpha(blue.light[60], '33')],
    '--color-on-accent': [white, white],
    '--color-text-accent': [blue.light[40], blue.light[65]],
    '--color-icon-accent': [blue.light[40], blue.light[65]],
    ...typeOnFourGrid,
    ...spaceOnEightGrid,
  },
  components: {
    // Shortcut keys inside a primary button (e.g. "Upload Ctrl U") read as white key caps with a dark label. Kbd draws
    // its cap from --color-neutral (a 6% black tint) and its label from --color-text-primary, which on the cobalt fill
    // gave dark-on-blue keys in light mode. The button's own label and icon use on-accent, not these tokens.
    // Month calendars (Calendar's side panel, date pickers) keep Astryx's own control sizes: a day cell is the medium height
    // and its button the small one, with a literal 2px half-gap that assumes the two differ by 4px. On the 32/40 grid sizes
    // a week was 280px, wider than the 256px side panel, and the gap no longer matched (2026-12-26). 32/28 is a 4-point
    // half step, which the grid allows where needed.
    calendar: {
      base: {
        '--size-element-md': '2rem',
        '--size-element-sm': '1.75rem',
      },
    },
    // Tool steps under a reply ("Searched the web"): Astryx sets their names in the code font at 12px, which read as
    // tiny monospace beside 16px replies (user, 2026-12-26). They are words, not code: body font, 16/24, secondary.
    'chat-tool-calls': {
      base: {
        '--text-supporting-size': 'var(--font-size-base)',
        '--text-supporting-leading': '1.5',
        '--font-family-code': 'var(--font-family-body)',
      },
    },
    // Key caps inside a primary button: white caps with dark labels in light mode, and in dark mode the same dark caps
    // with light labels as everywhere else (the sidebar's 10% white over the page colour, made solid so cobalt does not
    // show through). The button's own label keeps its on-accent colour in both.
    // Tooltips wait longer and fade in slower (user, 2026-12-28). Astryx opens them after 200ms and has no setting for
    // all of them; its fade keeps them invisible until it starts, so this delay adds to that: 0.6s of hovering in all.
    tooltip: {
      base: { animationDelay: '0.4s', animationDuration: '0.4s' },
    },
    // Muted cards (sources, files, suggestions) in dark mode: Astryx's 5% white made a hovered card exactly the colour of
    // the page around it (user, 2026-12-28: "should be lighter"). It now ends up clearly lighter than the page.
    'clickable-card': {
      'variant:muted': {
        '--color-overlay-hover': 'light-dark(#0000000D, #ffffff24)',
        '--color-overlay-pressed': 'light-dark(#0000001A, #ffffff33)',
      },
    },
    button: {
      base: {
        transition: 'background-image 0.175s, background-color 0.175s, color 0.175s, opacity 0.175s, transform 0.175s cubic-bezier(0.24, 1, 0.4, 1), box-shadow 0.35s cubic-bezier(0.34, 1.8, 0.64, 1)',
        ...edge('var(--color-overlay-hover)'),
      },
      'variant:secondary': edge('var(--color-neutral)'),
      'variant:primary': {
        '--color-neutral': 'light-dark(var(--color-on-accent), color-mix(in srgb, var(--color-on-accent) 10%, var(--color-background-body)))',
        '--color-text-primary': 'light-dark(var(--color-on-light), var(--color-on-dark))',
        '--color-border-emphasized': 'light-dark(color-mix(in srgb, var(--color-on-accent) 70%, var(--color-accent)), color-mix(in srgb, var(--color-on-accent) 20%, var(--color-background-body)))',
        // Every state wears the silk. Disabled, Astryx fades it and it stays still; busy, it flows by itself.
        backgroundColor: base,
        ...silkFill,
        ...edge(`color-mix(in srgb, ${base} 50%, transparent)`),
        ':not([aria-disabled="true"]):hover': { animationPlayState: 'running' },
        ':is([aria-busy="true"])': { animationPlayState: 'running' },
      },
    },
    // The current page in the sidebar is the app's main highlight: cobalt text and icon on the accent tint.
    'side-nav-item': {
      selected: {
        color: 'var(--color-text-accent)',
        backgroundColor: 'var(--color-accent-muted)',
      },
    },
  },
});
