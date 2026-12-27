import { useEffect, useState } from 'react';

/** How much slower the app moves than Astryx's neutral theme, which the exit times are written for (`motion` in kaiTheme.ts). */
export const tempo = 1.4;

/**
 * True while `open`, and for `ms` (times `tempo`) after it closes: an overlay keeps its content for its exit motion, then leaves the page.
 * Astryx dialogs keep their content in the document while closed, so an overlay that is rarely open mounts through this.
 */
export function useUntilExited(open: boolean, ms = 200) {
  const [present, setPresent] = useState(open);
  useEffect(() => {
    if (open) { setPresent(true); return undefined; }
    const timer = setTimeout(() => setPresent(false), ms * tempo);
    return () => clearTimeout(timer);
  }, [open, ms]);
  return open || present;
}
