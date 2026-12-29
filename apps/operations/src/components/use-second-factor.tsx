'use client';

import { type ReactElement, useState } from 'react';

import { SecondFactorNeeded } from './blocks';

/** What a screen knows of a refusal here: what follows from it and its support reference. */
interface CodeRefusal {
  readonly effect: string;
  readonly reference: string;
}

/**
 * The missing second factor of a screen, in one place for every screen that has a command. A command
 * that was refused for it is not made again by itself, so its refusal would stay on the screen for good
 * if the code was entered in another tab. "Enter the code" therefore ends that refusal and reads the
 * screen again, beside the gate's own question; a session that still has no code is refused again.
 */
export function useSecondFactor(readAgain: () => void): {
  /** A command was refused for it. */
  readonly onBlock: (refusal: Pick<CodeRefusal, 'reference'>) => void;
  /** What to show in place of the screen: for that command, or for the first of these reads. */
  readonly needed: (...reads: readonly (CodeRefusal | undefined)[]) => ReactElement | undefined;
} {
  const [blocked, setBlocked] = useState<Pick<CodeRefusal, 'reference'> | undefined>(undefined);
  return {
    onBlock: setBlocked,
    needed: (...reads) => {
      const refusal = blocked ?? reads.find((read) => read?.effect === 'second_factor');
      return refusal === undefined ? undefined : (
        <SecondFactorNeeded
          reference={refusal.reference}
          onRetry={() => {
            setBlocked(undefined);
            readAgain();
          }}
        />
      );
    },
  };
}
