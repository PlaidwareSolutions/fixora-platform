'use client';

import { createContext, useContext } from 'react';

import type { ScreenReads } from '@fixora/staff-shell';

import type { KeptDenial } from './access';

/**
 * What the shell tells the screens inside it (FIX-OPSW-005 D8): the signed-in user's id, so a
 * screen knows which review is "mine" (presentation only; the server decides), and whether the last
 * access re-ask could not be answered, in which case the screens disable their actions.
 */
export interface ShellState {
  /**
   * The server's permission list of the signed-in person (founder round 32): which surfaces the
   * navigation, the home and the page gate show. Presentation only (ADR-0012 R19). Unset means none.
   */
  readonly permissions?: readonly string[] | undefined;
  readonly userId?: string | undefined;
  readonly degraded?: KeptDenial | undefined;
  /** Asks the server for access again (the gate's retry); shown with the degraded notice. */
  readonly retryAccess?: (() => void) | undefined;
  /** A list re-read failed and the lists shown may be out of date: actions are switched off. */
  readonly staleLists?: boolean | undefined;
  /** The last read of the record did not answer; a lost connection alone is not that. */
  readonly readFailed?: boolean | undefined;
  /** A read is in flight (FIX-OPSW-007 D-3): actions wait for its answer, with no notice. */
  readonly readingAgain?: boolean | undefined;
}

export const ShellContext = createContext<ShellState>({});

export const useShell = (): ShellState => useContext(ShellContext);

/** The reads of the screen around a notice, unless the notice is told of others. */
export function useReads(told: ScreenReads | 'unsaid' | undefined): ScreenReads | 'unsaid' {
  const { readFailed, readingAgain } = useShell();
  return told ?? { failed: readFailed === true, running: readingAgain === true };
}
