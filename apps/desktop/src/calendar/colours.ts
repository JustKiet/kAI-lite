/**
 * Calendar colours. svc-calendar stores free text (10 characters for a calendar, 20 for an event), and the four ids
 * below are what this app has always written, so they stay the stored vocabulary. Each one is painted with an Astryx
 * palette hue (the tonal tokens `--color-background-<hue>`, `--color-icon-<hue>` and so on, which follow the light and
 * dark theme). Cobalt, the theme accent, is left to today, the current-time line and the primary action.
 */
export const COLOURS = ['blue-2', 'blue-3', 'blue-1', 'graphite'] as const;
export type Colour = (typeof COLOURS)[number];

/** The Astryx palette hues the four colours use: `Card`, `Badge` and `Icon` all take these names. */
export type Hue = 'blue' | 'cyan' | 'purple' | 'gray';

const HUES: Record<Colour, Hue> = { 'blue-2': 'blue', 'blue-3': 'cyan', 'blue-1': 'purple', graphite: 'gray' };

/** The palette hue a calendar colour is drawn in. */
export const hueOf = (colour: Colour): Hue => HUES[colour];

/** Names stored by other clients, mapped to the nearest board colour. `/calendar/setup` creates "teal". */
const legacy: Record<string, Colour> = {
  teal: 'blue-3', cyan: 'blue-3', green: 'blue-3',
  blue: 'blue-2', purple: 'blue-2', pink: 'blue-2',
  orange: 'blue-1', red: 'blue-1', yellow: 'blue-1',
  gray: 'graphite', grey: 'graphite',
};

export function colourOf(name: string | null | undefined): Colour {
  if (!name) return 'blue-2';
  if ((COLOURS as readonly string[]).includes(name)) return name as Colour;
  return legacy[name.toLowerCase()] ?? 'graphite';
}
