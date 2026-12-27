import { HStack } from '@astryxdesign/core/Stack';
import type { ReactNode } from 'react';
import { reducedMotion } from '../brand/motion';

/**
 * A control that comes and goes while the page around it stays: it fades and keeps its place, so nothing beside it moves.
 * While away it cannot be reached or read aloud.
 */
export function Appear({ shown, children }: { shown: boolean; children: ReactNode }) {
  return (
    <HStack style={{
      opacity: shown ? 1 : 0,
      visibility: shown ? 'visible' : 'hidden',
      pointerEvents: shown ? undefined : 'none',
      // Coming back, it can take focus at once; leaving, it stays visible until it has faded.
      transition: reducedMotion() ? 'none' : `opacity var(--duration-medium) var(--ease-standard), visibility ${shown ? '0s' : 'var(--duration-medium)'}`,
    }}>
      {children}
    </HStack>
  );
}
