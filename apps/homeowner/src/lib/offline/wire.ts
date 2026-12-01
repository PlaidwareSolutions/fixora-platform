import type { SessionController } from '@fixora/auth-client';

import type { KeptReads } from './kept-reads';

/**
 * Clears every kept read when the session that fetched it ends (FIX-HO-019 plan D-9; acceptance
 * criterion 3): the person's own sign-out and a person change (the controller's sign-out cleanups
 * run for both), and any `signed_out` or `session_expired` state (found by a restore, by another
 * tab's sign-out, by the session cap, or by the API refusing the session). `unavailable` means the
 * provider could not be reached: nothing is decided, so nothing is cleared. Returns the unwiring.
 */
export function wireKeptReads(
  session: Pick<SessionController, 'onSignOut' | 'subscribe' | 'getState'>,
  kept: Pick<KeptReads, 'clear'>,
): () => void {
  const clear = (): void => {
    void kept.clear();
  };
  const ended = (status: string): boolean =>
    status === 'signed_out' || status === 'session_expired';
  const offSignOut = session.onSignOut(clear);
  const offState = session.subscribe((state) => {
    if (ended(state.status)) clear();
  });
  if (ended(session.getState().status)) clear();
  return () => {
    offSignOut();
    offState();
  };
}
