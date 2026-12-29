'use client';

import { type Dispatch, type ReactElement, type SetStateAction, useState } from 'react';

import { SecondFactorNeeded } from './blocks';

/** What a screen knows of a refusal here: what follows from it and its support reference. */
interface CodeRefusal {
  readonly effect: string;
  readonly reference: string;
}

const isAboutCode = (refusal: CodeRefusal | undefined): boolean =>
  refusal?.effect === 'second_factor';

/** What a screen still shows once the code may have been entered. */
export const withoutCodeRefusal = <R extends CodeRefusal>(shown: R | undefined): R | undefined =>
  isAboutCode(shown) ? undefined : shown;

/** The refusal that replaces the screen: that of a command first, then of the first read in order. */
export const codeRefusalOf = <B, R extends CodeRefusal>(
  blocked: B | undefined,
  reads: readonly (R | undefined)[],
): B | R | undefined => blocked ?? reads.find(isAboutCode);

/**
 * The missing second factor of a screen, in one place for every screen that has a command. A command
 * that was refused for it is not made again by itself, so its refusal would stay on the screen for good
 * if the code was entered in another tab. "Enter the code" therefore ends that refusal and reads the
 * screen again, beside the gate's own question; a session that still has no code is refused again.
 * What the screen says about anything else stays: a command whose answer never came may have been
 * carried out, and the code changes nothing about that.
 */
export function useSecondFactor<R extends CodeRefusal = CodeRefusal>(
  readAgain: () => void,
  /** Where the screen keeps the last refusal it shows; only one about the code is ended here. */
  setShown?: Dispatch<SetStateAction<R | undefined>>,
): {
  /** A command was refused for it. */
  readonly onBlock: (refusal: Pick<CodeRefusal, 'reference'>) => void;
  /** What to show in place of the screen: for that command, or for the first of these reads. */
  readonly needed: (...reads: readonly (CodeRefusal | undefined)[]) => ReactElement | undefined;
} {
  const [blocked, setBlocked] = useState<Pick<CodeRefusal, 'reference'> | undefined>(undefined);
  return {
    onBlock: setBlocked,
    needed: (...reads) => {
      const refusal = codeRefusalOf(blocked, reads);
      return refusal === undefined ? undefined : (
        <SecondFactorNeeded
          reference={refusal.reference}
          onRetry={() => {
            setBlocked(undefined);
            setShown?.(withoutCodeRefusal);
            readAgain();
          }}
        />
      );
    },
  };
}
