import { useEffect, useState } from 'react';

/**
 * True while `open`, and for `ms` after it closes: an overlay keeps its content for its exit motion, then leaves the page.
 * Astryx dialogs keep their content in the document while closed, so an overlay that is rarely open mounts through this.
 */
export function useUntilExited(open: boolean, ms = 200) {
  const [present, setPresent] = useState(open);
  useEffect(() => {
    if (open) { setPresent(true); return undefined; }
    const timer = setTimeout(() => setPresent(false), ms);
    return () => clearTimeout(timer);
  }, [open, ms]);
  return open || present;
}
