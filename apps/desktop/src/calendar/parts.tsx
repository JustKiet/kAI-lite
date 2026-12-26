import { Icon } from '@astryxdesign/core/Icon';
import { Circle } from 'lucide-react';
import { hueOf, type Colour } from './colours';

/**
 * A filled dot in a calendar colour. Decorative: the colour's name, or the calendar's, is always in the text beside it.
 * The fill is the one inline style Astryx's `Icon` needs for a solid lucide glyph (`color` only sets the stroke).
 */
export function ColourDot({ colour, size = 'xsm' }: { colour: Colour; size?: 'xsm' | 'sm' | 'md' }) {
  return <Icon icon={Circle} size={size} color={hueOf(colour)} style={{ fill: 'currentColor' }} />;
}
