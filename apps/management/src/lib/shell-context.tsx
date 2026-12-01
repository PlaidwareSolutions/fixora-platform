'use client';

import { createContext, useContext } from 'react';

import type { KeptDenial } from './access';

/**
 * What the shell tells the screens inside it (FIX-OPSW-005 D8; FIX-MGMT-001 D9): the signed-in
 * user's id (presentation only; the server decides), whether the last access re-ask could not be
 * answered, whether the browser is offline, and from both whether authoritative actions may be
 * offered now. Management is online-only for authoritative actions (specification section 11): a
 * screen offers no mutation control while `actionsAllowed` is false, and refetches the current
 * version when the shell re-asks the server after reconnecting.
 */
export interface ShellState {
  readonly userId?: string | undefined;
  /**
   * The server's permission list of the signed-in person: which screens the navigation, the home and
   * the page gate show (FIX-MGMT-002 D-1). Presentation only (ADR-0012 R19). Unset means none.
   */
  readonly permissions?: readonly string[] | undefined;
  readonly degraded?: KeptDenial | undefined;
  /** The browser reports that it is offline. */
  readonly offline?: boolean | undefined;
  /** False while offline or degraded: every mutation control is unavailable. */
  readonly actionsAllowed: boolean;
  /** Asks the server for access again (the gate's retry); shown with the degraded notice. */
  readonly retryAccess?: (() => void) | undefined;
}

/** Outside the shell nothing may be changed. */
export const ShellContext = createContext<ShellState>({ actionsAllowed: false });

export const useShell = (): ShellState => useContext(ShellContext);

/** Whether authoritative actions may be offered (D9). Pure. */
export function actionsAllowed(input: {
  readonly offline: boolean;
  readonly degraded: KeptDenial | undefined;
}): boolean {
  return !input.offline && input.degraded === undefined;
}
