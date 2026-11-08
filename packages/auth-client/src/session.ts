import type { DestinationStore } from './destination.js';
import type {
  PasskeyListOutcome,
  RegisterPasskeyOutcome,
  SecondFactorOutcome,
  SecondFactorStatus,
  SignInOutcome,
  SignInProvider,
  SignInRequest,
  StartEnrolmentOutcome,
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
  /**
   * Counts the times a different person signed in over an expired session in place; a screen
   * keyed on it starts fresh instead of showing the first person's data.
   */
  readonly epoch?: number;
}

export type SessionListener = (state: SessionState) => void;

export interface SessionController {
  getState(): SessionState;
  subscribe(listener: SessionListener): () => void;
  restore(): Promise<SessionState>;
  signIn(request: SignInRequest): Promise<SignInOutcome>;
  /** Adds a passkey for the signed-in person; `not_supported` unless signed in and the provider can. */
  registerPasskey(): Promise<RegisterPasskeyOutcome>;
  /** FIX-SEC-004: whether the provider offers a second factor at all (presentation only). */
  readonly offersSecondFactor: boolean;
  /** FIX-SEC-004: the person's second factor; `unknown` unless signed in and the provider can tell. */
  secondFactorStatus(): Promise<SecondFactorStatus>;
  /** FIX-SEC-004: starts an enrolment; `not_supported` unless signed in and the provider can. */
  startSecondFactorEnrolment(): Promise<StartEnrolmentOutcome>;
  confirmSecondFactorEnrolment(code: string): Promise<SecondFactorOutcome>;
  challengeSecondFactor(code: string): Promise<SecondFactorOutcome>;
  /** The signed-in person's passkeys; `not_supported` unless signed in and the provider can. */
  listPasskeys(): Promise<PasskeyListOutcome>;
  /** Removes one passkey of the signed-in person. */
  removePasskey(id: string): Promise<RegisterPasskeyOutcome>;
  /** The signed-in person's email address when the provider knows it (never logged or stored). */
  accountEmail(): string | undefined;
  /** For the API client's credential hook; `undefined` unless signed in. */
  credential(): Promise<string | undefined>;
  /** Called by the app when the API answers `session_expired`; the screen keeps its input. */
  markExpired(): void;
  /**
   * Runs an API call and, if it answers "session expired", renews the session where the provider
   * allows it: `provider.restore()` once and, if that signs the person in, the call once more.
   * Only if the answer is still "expired" is the session marked expired (the person signs in
   * again). Never more than one renewal and one resend per call: no loop.
   */
  withRenewal<T>(call: () => Promise<T>, isExpired: (answer: T) => boolean): Promise<T>;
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
  let epoch = 0;
  /** The provider's id of the person last signed in, for the in-place re-sign-in comparison. */
  let person: string | undefined;
  let renewing: Promise<boolean> | undefined;

  function set(status: SessionStatus, signedOutByUser = false, bump = false): SessionState {
    if (bump) epoch += 1;
    if (
      bump ||
      state.status !== status ||
      state.signedOutByUser !== (signedOutByUser || undefined)
    ) {
      state = Object.freeze({
        status,
        ...(signedOutByUser ? { signedOutByUser: true } : {}),
        ...(epoch > 0 ? { epoch } : {}),
      });
      for (const listener of [...listeners]) listener(state);
    }
    return state;
  }

  const subjectOf = (): string | undefined => {
    try {
      return provider.subject?.();
    } catch {
      return undefined;
    }
  };

  function runCleanups(): void {
    for (const cleanup of [...cleanups]) {
      try {
        cleanup();
      } catch {
        // a failing cleanup never keeps the person signed in
      }
    }
  }

  function markExpired(): void {
    if (state.status === 'signed_in') set('session_expired');
  }

  /** One renewal at a time, however many calls found the session expired together. */
  function renew(): Promise<boolean> {
    if (state.status !== 'signed_in') return Promise.resolve(false);
    renewing ??= (async () => {
      try {
        return (await provider.restore()) === 'signed_in';
      } catch {
        return false;
      } finally {
        renewing = undefined;
      }
    })();
    return renewing;
  }

  /** A second-factor call: only for a signed-in person, and a failure of the call never throws. */
  async function secondFactorStep<T extends StartEnrolmentOutcome | SecondFactorOutcome>(
    step: (port: NonNullable<SignInProvider['secondFactor']>) => Promise<T>,
  ): Promise<T | { readonly kind: 'failed'; readonly reason: 'not_supported' | 'unavailable' }> {
    const port = provider.secondFactor;
    if (state.status !== 'signed_in' || port === undefined) {
      return { kind: 'failed', reason: 'not_supported' };
    }
    try {
      return await step(port);
    } catch {
      return { kind: 'failed', reason: 'unavailable' };
    }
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
      if (outcome === 'signed_in') person = subjectOf();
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
      if (outcome.kind === 'signed_in') {
        const now = subjectOf();
        // a different person over an expired session: nothing of the first person stays (review 16)
        const other =
          before === 'session_expired' &&
          person !== undefined &&
          now !== undefined &&
          now !== person;
        if (now !== undefined) person = now;
        if (other) {
          options.destinations?.clear();
          runCleanups();
        }
        set('signed_in', false, other);
      } else if (outcome.kind !== 'redirecting') {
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
    offersSecondFactor: provider.secondFactor !== undefined,
    async secondFactorStatus() {
      const port = provider.secondFactor;
      if (state.status !== 'signed_in' || port === undefined) return 'unknown';
      try {
        return await port.status();
      } catch {
        return 'unknown';
      }
    },
    startSecondFactorEnrolment() {
      return secondFactorStep((port) => port.startEnrolment());
    },
    confirmSecondFactorEnrolment(code: string) {
      return secondFactorStep((port) => port.confirmEnrolment(code));
    },
    challengeSecondFactor(code: string) {
      return secondFactorStep((port) => port.challenge(code));
    },
    async listPasskeys() {
      if (state.status !== 'signed_in' || provider.listPasskeys === undefined) {
        return { kind: 'failed', reason: 'not_supported' } as const;
      }
      try {
        return await provider.listPasskeys();
      } catch {
        return { kind: 'failed', reason: 'unavailable' } as const;
      }
    },
    async removePasskey(id: string) {
      if (state.status !== 'signed_in' || provider.removePasskey === undefined) {
        return { kind: 'failed', reason: 'not_supported' } as const;
      }
      try {
        return await provider.removePasskey(id);
      } catch {
        return { kind: 'failed', reason: 'unavailable' } as const;
      }
    },
    accountEmail() {
      if (state.status !== 'signed_in') return undefined;
      try {
        return provider.accountEmail?.();
      } catch {
        return undefined;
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
    markExpired,
    async withRenewal<T>(call: () => Promise<T>, isExpired: (answer: T) => boolean) {
      let answer = await call();
      if (!isExpired(answer)) return answer;
      if (await renew()) answer = await call();
      if (isExpired(answer)) markExpired();
      return answer;
    },
    async signOut() {
      set('signing_out');
      await provider.signOut().catch(() => undefined);
      options.destinations?.clear();
      person = undefined;
      runCleanups();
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
