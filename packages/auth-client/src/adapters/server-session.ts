import {
  NO_ORIGINS,
  type RestoreOutcome,
  type SecondFactorOutcome,
  type SecondFactorPort,
  type SecondFactorStatus,
  type SignInFailureReason,
  type SignInOutcome,
  type SignInProvider,
  type SignInRequest,
  type StartEnrolmentOutcome,
} from '../port.js';

/**
 * The server-session adapter of the sign-in port (FIX-SEC-005 D11; ADR-0013 option C): the browser
 * half of a staff application's backend-for-frontend. It talks only to the application's own
 * `/session` routes, on its own origin, with the HttpOnly cookie the server set; it holds no token,
 * so `credential()` is always `undefined` and the API client sends the request to the same origin,
 * where the server adds the bearer. No vendor name, SDK or script-readable session exists here.
 *
 * Every answer is the server's. A failure of the call itself is `unavailable`; nothing is retried.
 */

export interface ServerSessionSignInOptions {
  /** The sign-in routes' base path on the application origin; `/session` by default. */
  readonly basePath?: string;
  /** Told when sign-out could not end the session at the provider (the cookie is gone anyway). */
  readonly onRevokeFailed?: () => void;
  readonly fetch?: typeof globalThis.fetch;
}

const CODE = /^\d{6}$/;
const BASE_PATH = /^\/[a-z][a-z0-9-]*$/;
const PERSON = /^[A-Za-z0-9_-]{16,128}$/;
const REASONS: readonly SignInFailureReason[] = Object.freeze([
  'invalid',
  'expired',
  'rate_limited',
  'unavailable',
  'not_supported',
]);
const QR_DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_SECRET_LENGTH = 256;
const MAX_RECOVERY_CODES = 32;

type Answer = Record<string, unknown> | undefined;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function reasonOf(answer: Answer): SignInFailureReason {
  const reason = answer?.reason;
  return typeof reason === 'string' && (REASONS as readonly string[]).includes(reason)
    ? (reason as SignInFailureReason)
    : 'unavailable';
}

export function createServerSessionSignInProvider(
  options: ServerSessionSignInOptions = {},
): SignInProvider {
  const basePath = options.basePath ?? '/session';
  if (!BASE_PATH.test(basePath)) {
    throw new TypeError('createServerSessionSignInProvider: basePath must be one path segment');
  }
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  /** The server's opaque per-person value; never the provider's id. */
  let person: string | undefined;

  /** One call to the application's own route; `undefined` when it failed or did not answer JSON. */
  async function call(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, string>,
  ): Promise<{ status: number; answer: Answer } | undefined> {
    try {
      const response = await doFetch(`${basePath}${path}`, {
        method,
        headers: {
          accept: 'application/json',
          ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
        },
        ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
      });
      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch {
        parsed = undefined;
      }
      return { status: response.status, answer: isRecord(parsed) ? parsed : undefined };
    } catch {
      return undefined;
    }
  }

  async function step(path: string, body: Record<string, string>): Promise<Answer | 'failed'> {
    const result = await call('POST', path, body);
    if (result?.status !== 200 || result.answer === undefined) return 'failed';
    return result.answer;
  }

  async function signIn(request: SignInRequest): Promise<SignInOutcome> {
    if (request.method !== 'email_code') return { kind: 'failed', reason: 'not_supported' };
    if (request.step === 'send') {
      // attaching an address to a held session is the homeowner app's step, not the staff form's
      if (request.attach === true) return { kind: 'failed', reason: 'not_supported' };
      const answer = await step('/email-code', { email: request.email });
      if (answer === 'failed') return { kind: 'failed', reason: 'unavailable' };
      return answer?.outcome === 'code_sent'
        ? { kind: 'code_sent' }
        : { kind: 'failed', reason: reasonOf(answer) };
    }
    if (!CODE.test(request.code)) return { kind: 'failed', reason: 'invalid' };
    const answer = await step('/email-code/confirm', { code: request.code });
    if (answer === 'failed') return { kind: 'failed', reason: 'unavailable' };
    if (answer?.outcome !== 'signed_in') return { kind: 'failed', reason: reasonOf(answer) };
    // the person is learned from the server's own state read
    return (await restore()) === 'signed_in'
      ? { kind: 'signed_in' }
      : { kind: 'failed', reason: 'unavailable' };
  }

  async function restore(): Promise<RestoreOutcome> {
    const result = await call('GET', '');
    const state = result?.answer?.state;
    if (result?.status === 200 && state === 'signed_in') {
      const value = result.answer?.person;
      person = typeof value === 'string' && PERSON.test(value) ? value : undefined;
      return 'signed_in';
    }
    if (result?.status === 200 && state === 'signed_out') {
      person = undefined;
      return 'signed_out';
    }
    return 'unavailable';
  }

  async function totp(path: string, code: string): Promise<SecondFactorOutcome> {
    if (!CODE.test(code)) return { kind: 'failed', reason: 'invalid' };
    const answer = await step(path, { code });
    if (answer === 'failed') return { kind: 'failed', reason: 'unavailable' };
    return answer?.outcome === 'verified'
      ? { kind: 'verified' }
      : { kind: 'failed', reason: reasonOf(answer) };
  }

  const secondFactor: SecondFactorPort = Object.freeze({
    async status(): Promise<SecondFactorStatus> {
      const result = await call('GET', '/second-factor');
      const status = result?.answer?.status;
      return result?.status === 200 && (status === 'enrolled' || status === 'not_enrolled')
        ? status
        : 'unknown';
    },
    async startEnrolment(): Promise<StartEnrolmentOutcome> {
      const answer = await step('/second-factor/enrolment', {});
      if (answer === 'failed') return { kind: 'failed', reason: 'unavailable' };
      if (answer?.outcome !== 'started') return { kind: 'failed', reason: reasonOf(answer) };
      const enrolment = isRecord(answer.enrolment) ? answer.enrolment : {};
      const { secret, qr_image: qr, recovery_codes: codes } = enrolment;
      if (typeof secret !== 'string' || secret === '' || secret.length > MAX_SECRET_LENGTH) {
        return { kind: 'failed', reason: 'unavailable' };
      }
      const recoveryCodes = Array.isArray(codes)
        ? (codes as unknown[])
            .filter((c): c is string => typeof c === 'string' && c !== '')
            .slice(0, MAX_RECOVERY_CODES)
        : [];
      return {
        kind: 'started',
        enrolment: Object.freeze({
          secret,
          ...(typeof qr === 'string' && QR_DATA_URL.test(qr) ? { qrImage: qr } : {}),
          recoveryCodes: Object.freeze(recoveryCodes),
        }),
      };
    },
    confirmEnrolment: (code: string) => totp('/second-factor/enrolment/confirm', code),
    challenge: (code: string) => totp('/second-factor/challenge', code),
  });

  return Object.freeze({
    name: 'server-session',
    methods: Object.freeze(['email_code'] as const),
    oauthProviders: Object.freeze([]),
    contentSecurityOrigins: NO_ORIGINS,
    secondFactor,
    restore,
    signIn,
    subject: () => person,
    // the browser holds no credential: the application's server adds it (ADR-0013 option C)
    credential: () => Promise.resolve(undefined),
    async signOut() {
      person = undefined;
      const result = await call('POST', '/sign-out');
      if (result?.status !== 200 || result.answer?.revoked !== true) options.onRevokeFailed?.();
    },
  });
}
