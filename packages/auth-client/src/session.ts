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
   * Counts the times the person signed in may have changed under a mounted screen: a sign-in, a
   * renewal or a restore that arrives while someone was already signed in on this controller and
   * does not name the same provider subject (a different subject, or one that cannot be compared
   * because either is unknown: fail closed). A screen keyed on it starts fresh instead of showing
   * the first person's data.
   */
  readonly epoch?: number;
  /**
   * `true` on a `session_expired` state that only a step asking for a recent sign-in produced. The
   * person is still signed in, so a screen must not say that the session has ended.
   */
  readonly confirmOnly?: boolean;
}

/**
 * What a call's answer says of the session: `true` when the credential was refused, and
 * `'recent_sign_in'` when it was accepted but is too old for this one step (ADR-0014 decision 2):
 * the person is still signed in and only confirms that it is them.
 */
export type ExpiredAnswer = boolean | 'recent_sign_in';

export type SessionListener = (state: SessionState) => void;

/** Thrown by a bound `withRenewal` asked to send after the person may have changed; nothing is sent. */
export class SessionChangedError extends Error {
  constructor() {
    super('the person signed in may have changed since this run started; nothing was sent');
    this.name = 'SessionChangedError';
  }
}

/** One run bound to the person signed in when it started (`SessionController.bind()`). */
export interface BoundSession {
  /**
   * As the controller's `withRenewal`, with every call sent under the generation of `bind()`: a
   * renewal resends only while that generation holds. Once it has moved the call is NOT made and
   * `SessionChangedError` is thrown (check `current()` first).
   */
  withRenewal<T>(call: () => Promise<T>, isExpired: (answer: T) => ExpiredAnswer): Promise<T>;
  /** `true` while no person change and no sign-out has happened since `bind()` (a function property: pass it as is). */
  readonly current: () => boolean;
}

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
  /**
   * Called by the app when the API answers `session_expired`; the screen keeps its input.
   * `'recent_sign_in'`: only a step needs a newer sign-in (`SessionState.confirmOnly`).
   */
  markExpired(reason?: 'recent_sign_in' | undefined): void;
  /**
   * The session was ended somewhere else, for example by a sign-out in another tab. As `markExpired`,
   * and nothing sent before is sent again: the person who signs in next may be another one.
   */
  endedElsewhere(): void;
  /**
   * Runs an API call and, if it answers "session expired", renews the session where the provider
   * allows it: `provider.restore()` once and, if that signs the SAME person in, the call once more.
   * Only if the answer is still "expired" is the session marked expired (the person signs in
   * again). Never more than one renewal and one resend per call: no loop. If the renewal signs in
   * a person who cannot be shown to be the same one (another subject, or an unknown one on either
   * side), the call is NOT resent: the sign-out cleanups run, the epoch moves on (mounted screens
   * start afresh), the session stays signed in for the new person, and the first answer is returned.
   */
  withRenewal<T>(call: () => Promise<T>, isExpired: (answer: T) => ExpiredAnswer): Promise<T>;
  /**
   * G-CMD-RETRY-PERSON-1: binds a run of several calls (one submission and its retries) to the
   * person signed in now. Its `withRenewal` sends every call under the generation of this moment;
   * its `current()` answers `false` once the person may have changed since (a person-changing
   * arrival, or a sign-out). A run checks `current()` before each retry and ends without sending.
   */
  bind(): BoundSession;
  /** Ends the session at the provider, forgets the deep link, runs the sign-out cleanups. */
  signOut(): Promise<void>;
  /** Registers a cleanup run at sign-out (the app clears its in-memory copies of user data). */
  onSignOut(cleanup: () => void): () => void;
}

/** `ended`: the provider says that nobody is signed in; `failed`: it could not be renewed or asked. */
type Renewal = 'same' | 'changed' | 'failed' | 'ended';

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
  /** The provider's id of the person last signed in, for the same-person comparison. */
  let person: string | undefined;
  /**
   * Whether someone has been signed in on this controller since the last sign-out, named or not:
   * an arrival while held is compared with `person`, and an unknown subject fails closed.
   */
  let held = false;
  /**
   * Moves whenever the person a call could have been sent as may have gone: on every `'changed'`
   * arrival and at every sign-out (review MAJOR 1). A call is resent only if its generation is still
   * the one it was first sent under, so a late "expired" answer, or a sign-out and sign-in during a
   * renewal, never resends the first person's call as someone else.
   */
  let generation = 0;
  let renewing: Promise<Renewal> | undefined;

  function set(
    status: SessionStatus,
    signedOutByUser = false,
    bump = false,
    confirmOnly = false,
  ): SessionState {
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
        ...(confirmOnly ? { confirmOnly: true } : {}),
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

  /**
   * Every way into `signed_in` comes through here (FIX-AUTH-CLIENT-RENEWAL-SUBJECT, lead ruling of
   * 2026-11-29). The first arrival after a sign-out is nobody's successor. A later one is the same
   * person only when both subjects are known and equal; otherwise (another person, or either side
   * unknown) it fails closed: the deep link and the first person's in-memory copies are dropped,
   * and the caller bumps the epoch.
   */
  function arrive(now: string | undefined): 'first' | 'same' | 'changed' {
    if (!held) {
      held = true;
      person = now;
      return 'first';
    }
    const same = person !== undefined && now !== undefined && now === person;
    person = now;
    if (same) return 'same';
    generation += 1;
    options.destinations?.clear();
    runCleanups();
    return 'changed';
  }

  /**
   * The first reason stays: once the person is asked, `credential()` gives nothing, so every later
   * call is refused for that alone and says nothing of the session. A call that was already out and
   * found the session really ended is not told apart; signing in, which is asked anyway, cures both.
   */
  function markExpired(reason?: 'recent_sign_in'): void {
    if (state.status === 'signed_in') {
      set('session_expired', false, false, reason === 'recent_sign_in');
    }
  }

  /**
   * One renewal at a time, however many calls found the session expired together; the person is
   * compared once, inside the shared renewal, so the cleanups and the epoch move at most once.
   */
  function renew(): Promise<Renewal> {
    if (state.status !== 'signed_in') return Promise.resolve('failed');
    renewing ??= (async (): Promise<Renewal> => {
      const startedAt = generation;
      try {
        let outcome;
        try {
          outcome = await provider.restore();
        } catch {
          return 'failed';
        }
        // a sign-out (or an expiry) while the provider answered wins: nothing is renewed or resent
        if (state.status !== 'signed_in') return 'failed';
        if (outcome !== 'signed_in') return outcome === 'signed_out' ? 'ended' : 'failed';
        // the person changed while the provider answered (a sign-out and sign-in, or a sign-in that
        // was someone else): the change has already run its cleanups; nothing here is the same
        if (generation !== startedAt) return 'changed';
        if (arrive(subjectOf()) !== 'changed') return 'same';
        set('signed_in', false, true);
        return 'changed';
      } finally {
        renewing = undefined;
      }
    })();
    return renewing;
  }

  /**
   * Runs one call sent under generation `sentAs` and, if it answers "expired", renews where the
   * provider allows it and resends once, only while `sentAs` still holds (review MAJOR 1).
   */
  async function withRenewalAt<T>(
    sentAs: number,
    call: () => Promise<T>,
    isExpired: (answer: T) => ExpiredAnswer,
  ): Promise<T> {
    let answer = await call();
    if (!isExpired(answer)) return answer;
    // a late answer: the person it was sent as has already gone (another call's renewal, or a
    // sign-out); nothing is renewed for it, resent or marked expired
    if (generation !== sentAs) return answer;
    let renewal = await renew();
    // second review m1: the renewal this call joined had started before the generation moved, and
    // this call was sent after the move; that renewal says nothing about this call's person, so
    // one fresh renewal is asked for (the shared one has settled)
    if (renewal === 'changed' && generation === sentAs) renewal = await renew();
    // another (or an unnamed) person now holds the session: the first person's call is not
    // resent, and the new person is not asked to sign in again; the remount discards the caller
    if (renewal === 'changed' || generation !== sentAs) return answer;
    if (renewal === 'same') answer = await call();
    const expired = isExpired(answer);
    if (expired !== false && generation === sentAs) {
      markExpired(expired === true || renewal === 'ended' ? undefined : expired);
    }
    return answer;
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
      if (outcome === 'signed_in') {
        return set('signed_in', false, arrive(subjectOf()) === 'changed');
      }
      return set(outcome === 'unavailable' ? 'unavailable' : 'signed_out');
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
        // a person who may differ from the one signed in before (over an expired session, or on a
        // held one: attach, step-up): nothing of the first person stays (review 16; fail closed)
        set('signed_in', false, arrive(subjectOf()) === 'changed');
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
    endedElsewhere() {
      generation += 1;
      markExpired();
      // it was asked only to confirm, and now the session is gone: the screen says so
      if (state.confirmOnly === true) {
        state = Object.freeze({ status: 'session_expired', ...(epoch > 0 ? { epoch } : {}) });
        for (const listener of [...listeners]) listener(state);
      }
    },
    withRenewal<T>(call: () => Promise<T>, isExpired: (answer: T) => ExpiredAnswer) {
      // the generation the call is sent under: it may be resent only while that one still holds
      return withRenewalAt(generation, call, isExpired);
    },
    bind(): BoundSession {
      const at = generation;
      return Object.freeze({
        withRenewal<T>(
          call: () => Promise<T>,
          isExpired: (answer: T) => ExpiredAnswer,
        ): Promise<T> {
          if (generation !== at) return Promise.reject(new SessionChangedError());
          return withRenewalAt(at, call, isExpired);
        },
        current: () => generation === at,
      });
    },
    async signOut() {
      generation += 1; // a call sent before the sign-out is never resent after it
      set('signing_out');
      await provider.signOut().catch(() => undefined);
      options.destinations?.clear();
      person = undefined;
      held = false;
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
