import type { SessionController, SignInProvider } from '@fixora/auth-client';

import type { DraftStore } from './drafts.js';

/**
 * Drops what was typed when the person at the keyboard may have changed (FIX-OPSW-005 minor 13): after
 * a session ended, signing in again keeps the drafts only if the provider names the same person
 * before and after. If either id is unknown the person cannot be told apart, so it fails closed and
 * the drafts go. (Since FIX-AUTH-CLIENT-RENEWAL-SUBJECT the session controller also fails closed
 * there and moves the epoch; this guard stays as the app's own rule for its in-memory copies, defence
 * in depth.) Returns the unsubscribe function.
 */
export function guardDrafts(
  session: Pick<SessionController, 'subscribe' | 'getState'>,
  provider: Pick<SignInProvider, 'subject'>,
  drafts: Pick<DraftStore, 'clear'>,
): () => void {
  const subject = (): string | undefined => {
    try {
      return provider.subject?.();
    } catch {
      return undefined;
    }
  };
  let last: string | undefined;
  let wasExpired = false;
  const look = (status: string): void => {
    if (status === 'session_expired') {
      wasExpired = true;
    } else if (status === 'signed_in') {
      const now = subject();
      if (wasExpired && (last === undefined || now === undefined || now !== last)) drafts.clear();
      last = now;
      wasExpired = false;
    } else if (status === 'signed_out') {
      wasExpired = false;
      last = undefined;
    }
  };
  look(session.getState().status);
  return session.subscribe((state) => {
    look(state.status);
  });
}
