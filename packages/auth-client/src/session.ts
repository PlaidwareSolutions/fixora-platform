import type { DestinationStore } from './destination.js';
import type {
  RegisterPasskeyOutcome,
  SignInOutcome,
  SignInProvider,
  SignInRequest,
} from './port.js';

/**
 * The session controller (FIX-HO-001 D3, frozen): the one place a web client's session state lives.
 * It holds no credential itself; `credential()` asks the provider each time. Server data is never
 * stored here: a session state is never authority, and every protected screen reads the server.
 */

export type SessionStatus =
  | 'restoring'
  | 'signed_out'
  | 'signing_in'
  | 'signed_in'
  | 'session_expired'
  | 'signing_out'
  | 'unavailable';

export interface SessionState {
  readonly status: SessionStatus;
  /**
   * `true` on the `signed_out` state a person's own sign-out produced: a guard must not remember the
   * page they signed out from as a deep link for the next person on the tab.
   */
  readonly signedOutByUser?: boolean;
}

export type SessionListener = (state: SessionState) => void;

export interface SessionController {
  getState(): SessionState;
  subscribe(listener: SessionListener): () => void;
  restore(): Promise<SessionState>;
  signIn(request: SignInRequest): Promise<SignInOutcome>;
  /** Adds a passkey for the signed-in person; `not_supported` unless signed in and the provider can. */
  registerPasskey(): Promise<RegisterPasskeyOutcome>;
  /** For the API client's credential hook; `undefined` unless signed in. */
  credential(): Promise<string | undefined>;
  /** Called by the app when the API answers `session_expired`; the screen keeps its input. */
  markExpired(): void;
  /** Ends the session at the provider, forgets the deep link, runs the sign-out cleanups. */
  signOut(): Promise<void>;
  /** Registers a cleanup run at sign-out (the app clears its in-memory copies of user data). */
  onSignOut(cleanup: () => void): () => void;
}

export interface SessionControllerOptions {
  readonly provider: SignInProvider;
  readonly destinations?: DestinationStore;
}

export function createSessionController(options: SessionControllerOptions): SessionController {
  const { provider } = options;
  let state: SessionState = Object.freeze({ status: 'restoring' });
  const listeners = new Set<SessionListener>();
  const cleanups = new Set<() => void>();

  function set(status: SessionStatus, signedOutByUser = false): SessionState {
    if (state.status !== status || state.signedOutByUser !== (signedOutByUser || undefined)) {
      state = Object.freeze(signedOutByUser ? { status, signedOutByUser: true } : { status });
      for (const listener of [...listeners]) listener(state);
    }
    return state;
  }

  return Object.freeze({
    getState: () => state,
    subscribe(listener: SessionListener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async restore() {
      let outcome;
      try {
        outcome = await provider.restore();
      } catch {
        outcome = 'unavailable' as const;
      }
      return set(
        outcome === 'signed_in'
          ? 'signed_in'
          : outcome === 'unavailable'
            ? 'unavailable'
            : 'signed_out',
      );
    },
    async signIn(request: SignInRequest) {
      const before = state.status;
      // re-authenticating an expired session keeps the status, so the protected screen stays mounted
      if (before !== 'session_expired') set('signing_in');
      let outcome: SignInOutcome;
      try {
        outcome = await provider.signIn(request);
      } catch {
        outcome = { kind: 'failed', reason: 'unavailable' };
      }
      if (outcome.kind === 'signed_in') set('signed_in');
      else if (outcome.kind !== 'redirecting') {
        // a provider outage neither signs in nor signs out (AC-08): the earlier state stands
        set(before === 'signing_in' || before === 'restoring' ? 'signed_out' : before);
      }
      return outcome;
    },
    async registerPasskey() {
      if (state.status !== 'signed_in' || provider.registerPasskey === undefined) {
        return { kind: 'failed', reason: 'not_supported' } as const;
      }
      try {
        return await provider.registerPasskey();
      } catch {
        return { kind: 'failed', reason: 'unavailable' } as const;
      }
    },
    async credential() {
      if (state.status !== 'signed_in') return undefined;
      try {
        return await provider.credential();
      } catch {
        return undefined;
      }
    },
    markExpired() {
      if (state.status === 'signed_in') set('session_expired');
    },
    async signOut() {
      set('signing_out');
      await provider.signOut().catch(() => undefined);
      options.destinations?.clear();
      for (const cleanup of [...cleanups]) {
        try {
          cleanup();
        } catch {
          // a failing cleanup never keeps the person signed in
        }
      }
      set('signed_out', true);
    },
    onSignOut(cleanup: () => void) {
      cleanups.add(cleanup);
      return () => {
        cleanups.delete(cleanup);
      };
    },
  });
}
