import { BearerCredential, STAFF_SESSION_MAX_AGE_MS } from '@fixora/platform-auth';
import type {
  ProviderSession,
  RefreshOutcome,
  SendEmailCodeOutcome,
  ServerEnrolment,
  ServerSecondFactorStatus,
  ServerSignInFailure,
  ServerSignInFailureReason,
  ServerSignInProvider,
  SessionOutcome,
  StartEnrolmentServerOutcome,
} from '@fixora/platform-auth/staff-session';
import { isRecord } from '@fixora/shared-types';

import { type StytchConfig, type StytchSettings, stytchSettingsFrom } from './config.js';
import {
  type AuthProviderObservers,
  type AuthProviderOperation,
  type AuthProviderOutcome,
  createCallWatch,
} from './observe.js';
import { EXPIRED_ERROR_TYPES, INVALID_ERROR_TYPES, STYTCH_PROVIDER_NAME } from './provider.js';

/**
 * The Stytch adapter of the staff backend-for-frontend's server sign-in port (FIX-SEC-005 D10), over
 * the vendor's backend HTTPS API and an injected `fetch`; no SDK. The only module that knows these
 * endpoints, field names and error types. Calls and fields are from the vendor's public API reference
 * and are unverified against a live project (G-SEC-005-1): a wrong guess fails closed.
 *
 * - The email code is the login-only send (`/v1/otps/email/send`): it never creates a provider user
 *   (FIX-SEC-004 D14). An address the provider does not know answers `sent` with no attempt.
 * - A session starts at the founder's staff length (OD-HO-001-04 item 7, `STAFF_SESSION_MAX_AGE_MS`).
 * - The session check (`/v1/sessions/authenticate`) sends no duration, so it never extends a session.
 * - An enrolment is refused when the person already has a verified authenticator (FIX-SEC-004 D13a).
 * - The authenticator step sends no duration either: a factor joins the session, never extends it.
 *
 * Reports each call by a closed outcome only (`observe.ts`). A failure carries a stable reason only:
 * never the secret, a token, a code, an address or the vendor's answer.
 */

/** The vendor's API host per environment (vendor documentation; not configuration). */
export const STYTCH_API_ORIGINS = Object.freeze({
  test: 'https://test.stytch.com',
  live: 'https://api.stytch.com',
});

/** The staff session length the provider is asked for, in minutes (the existing 8-hour constant). */
const SESSION_MINUTES = STAFF_SESSION_MAX_AGE_MS / 60_000;
/** Implementation bounds, as the browser adapter's (FIX-SEC-004 D12); not policy. */
const EMAIL_CODE_MINUTES = 10;
const TOTP_ENROLMENT_MINUTES = 10;
const MAX_SECRET_LENGTH = 256;
const MAX_RECOVERY_CODES = 32;
const MAX_TOKEN_LENGTH = 4096;
const MAX_SUBJECT_LENGTH = 256;
const DEFAULT_TIMEOUT_MS = 5000;

const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const TOKEN = /^[A-Za-z0-9._~+/=-]+$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const CODE = /^\d{6}$/;
const QR_DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const CONTROL = /\p{Cc}/u;
/** Only a loopback stub may replace the vendor's host (FIX-SEC-005 M10). */
const LOOPBACK_ORIGIN = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d{1,5}$/;
const CONFIGURATION_ERROR_TYPES = new Set(['unauthorized_credentials']);

export interface StytchServerSignInOptions extends AuthProviderObservers {
  /** The loaded `stytch` section with the three Stytch keys; `AUTH_PROVIDER` is not consulted. */
  readonly config: StytchConfig;
  readonly appEnv?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  /**
   * A loopback origin that replaces the vendor's host, for the browser suite's stub only. Refused
   * unless it is `http` on a loopback address, so the project secret can only ever travel to the
   * vendor's host or to this machine.
   */
  readonly apiOrigin?: string;
}

type Answer =
  | { readonly kind: 'ok'; readonly body: Record<string, unknown> }
  | { readonly kind: 'refused'; readonly status: number; readonly type: string | undefined }
  | { readonly kind: 'unavailable' };

const fail = (reason: ServerSignInFailureReason): ServerSignInFailure => ({
  kind: 'failed',
  reason,
});

function isSubject(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= MAX_SUBJECT_LENGTH &&
    !CONTROL.test(value)
  );
}

function isToken(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_TOKEN_LENGTH && TOKEN.test(value);
}

/** The session of a vendor answer, or `undefined` when any part of it cannot be trusted. */
function sessionOf(body: Record<string, unknown>): ProviderSession | undefined {
  const session = isRecord(body.session) ? body.session : undefined;
  const subject = session?.user_id ?? body.user_id;
  const token = body.session_token;
  const jwt = body.session_jwt;
  const started = session?.started_at;
  const id = session?.session_id;
  if (!isSubject(subject) || !isToken(token) || !isToken(jwt) || !JWT.test(jwt)) return undefined;
  if (typeof started !== 'string' || !ISO_UTC.test(started)) return undefined;
  const startedAt = Date.parse(started);
  if (Number.isNaN(startedAt)) return undefined;
  return Object.freeze({
    ...(isSubject(id) ? { id } : {}),
    subject,
    sessionToken: new BearerCredential(token),
    bearer: new BearerCredential(jwt),
    startedAt,
  });
}

const holdsSession = (body: Record<string, unknown>): boolean => sessionOf(body) !== undefined;

/** Why a step failed, from the vendor's refusal (as the browser adapter maps it, FIX-SEC-004). */
function reasonOf(answer: Answer): ServerSignInFailureReason {
  if (answer.kind !== 'refused') return 'unavailable';
  const { status, type } = answer;
  if (status === 429) return 'rate_limited';
  if (type !== undefined && CONFIGURATION_ERROR_TYPES.has(type)) return 'unavailable';
  if (type?.includes('expired') === true) return 'expired';
  if ((status === 401 || status === 403) && type === undefined) return 'unavailable';
  if (status >= 400 && status < 500) return 'invalid';
  return 'unavailable';
}

/**
 * Why an enrolment could not start. It carries no input of the person, so another refusal is the
 * project not offering the factor (the owner's setting): `not_supported`, never "invalid".
 */
function enrolmentReason(answer: Answer): ServerSignInFailureReason {
  if (answer.kind !== 'refused') return 'unavailable';
  if (answer.status === 429) return 'rate_limited';
  if (answer.type !== undefined && CONFIGURATION_ERROR_TYPES.has(answer.type)) return 'unavailable';
  if (answer.status === 401 || (answer.type?.includes('session') ?? false)) return 'expired';
  if (answer.status >= 400 && answer.status < 500) return 'not_supported';
  return 'unavailable';
}

function enrolmentOf(body: Record<string, unknown>): StartEnrolmentServerOutcome {
  const { secret, qr_code: qr, recovery_codes: codes } = body;
  if (typeof secret !== 'string' || secret === '' || secret.length > MAX_SECRET_LENGTH) {
    return fail('unavailable');
  }
  const qrImage =
    typeof qr === 'string' && QR_DATA_URL.test(qr)
      ? qr
      : typeof qr === 'string' && BASE64.test(qr)
        ? `data:image/png;base64,${qr}`
        : undefined;
  const recoveryCodes = Array.isArray(codes)
    ? (codes as unknown[])
        .filter((code): code is string => typeof code === 'string' && code !== '')
        .slice(0, MAX_RECOVERY_CODES)
    : [];
  const enrolment: ServerEnrolment = Object.freeze({
    secret,
    ...(qrImage === undefined ? {} : { qrImage }),
    recoveryCodes: Object.freeze(recoveryCodes),
  });
  return { kind: 'started', enrolment };
}

const SESSION_REFUSALS = [...INVALID_ERROR_TYPES, ...EXPIRED_ERROR_TYPES];
const CODE_REFUSALS = [
  'otp_code_not_found',
  'otp_expired',
  'totp_code_not_found',
  'totp_code_expired',
  'unable_to_auth_totp_code',
];

/**
 * The provider's names for a refusal of what the person presented, per operation; used for the report
 * only, never for what the person is told. A read and an enrolment present nothing of the person's, so
 * neither has one. Unverified against a live project, as the names above: a name missing here is
 * reported as a provider failure, never hidden.
 */
const REFUSALS: Readonly<
  Record<Exclude<AuthProviderOperation, 'session_check'>, ReadonlySet<string>>
> = {
  session_refresh: new Set(SESSION_REFUSALS),
  session_revoke: new Set(SESSION_REFUSALS),
  email_code_send: new Set(['email_not_found', 'user_not_found']),
  email_code_confirm: new Set(CODE_REFUSALS),
  authenticator_read: new Set(),
  authenticator_enrol: new Set(),
  authenticator_confirm: new Set([...CODE_REFUSALS, ...SESSION_REFUSALS]),
};

/** How a `4xx` answer is reported: the person's own refusal, or a fault of the provider or the project. */
function refusalOutcome(
  operation: keyof typeof REFUSALS,
  status: number,
  type: string | undefined,
): AuthProviderOutcome {
  if (status === 429) return 'throttled';
  if (type === undefined) return 'unreadable';
  if (CONFIGURATION_ERROR_TYPES.has(type)) return 'credentials_rejected';
  return REFUSALS[operation].has(type) ? 'refused' : 'unreadable';
}

/** How a call that broke off is reported: by the status that did arrive when that says it, else by the loss. */
function brokenOffOutcome(status: number | undefined, timedOut: boolean): AuthProviderOutcome {
  if (status === 429) return 'throttled';
  if (status !== undefined && status >= 500) return 'provider_error';
  return timedOut ? 'timeout' : 'unreachable';
}

export function createStytchServerSignInProvider(
  options: StytchServerSignInOptions,
): ServerSignInProvider {
  const settings: StytchSettings | undefined = stytchSettingsFrom(
    { ...options.config, AUTH_PROVIDER: 'stytch' },
    options.appEnv,
  );
  if (settings === undefined) throw new TypeError('createStytchServerSignInProvider: no settings');
  if (options.apiOrigin !== undefined && !LOOPBACK_ORIGIN.test(options.apiOrigin)) {
    throw new TypeError('createStytchServerSignInProvider: apiOrigin must be http on loopback');
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) {
    throw new TypeError('createStytchServerSignInProvider: timeoutMs must be 1 to 60000');
  }
  const host = options.apiOrigin ?? STYTCH_API_ORIGINS[settings.environment];
  const http = options.fetch ?? fetch;
  const basic = (): string =>
    `Basic ${Buffer.from(`${settings.projectId}:${settings.secret.reveal()}`, 'utf8').toString('base64')}`;

  const watch = createCallWatch(options);

  /** `usable` tells the report whether a `200` answer holds what the caller needs from it. */
  async function call(
    operation: keyof typeof REFUSALS,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    usable: (answer: Record<string, unknown>) => boolean = () => true,
  ): Promise<Answer> {
    const report = watch(operation);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);
    let status: number | undefined;
    try {
      const response = await http(`${host}${path}`, {
        method,
        headers: {
          accept: 'application/json',
          authorization: basic(),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: controller.signal,
      });
      status = response.status;
      const text = await response.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
      if (response.status === 200) {
        if (!isRecord(parsed)) {
          report('unreadable', response.status);
          return { kind: 'unavailable' };
        }
        if (usable(parsed)) report('ok');
        else report('unreadable', response.status);
        return { kind: 'ok', body: parsed };
      }
      if (response.status >= 400 && response.status < 500) {
        const named = isRecord(parsed) ? parsed.error_type : undefined;
        const type = typeof named === 'string' ? named : undefined;
        report(refusalOutcome(operation, response.status, type), response.status);
        return { kind: 'refused', status: response.status, type };
      }
      report(response.status >= 500 ? 'provider_error' : 'unreadable', response.status);
      return { kind: 'unavailable' };
    } catch {
      report(brokenOffOutcome(status, controller.signal.aborted), status);
      return { kind: 'unavailable' };
    } finally {
      clearTimeout(timer);
    }
  }

  async function hasAuthenticator(subject: string): Promise<boolean | undefined> {
    const answer = await call(
      'authenticator_read',
      'GET',
      `/v1/users/${encodeURIComponent(subject)}`,
    );
    if (answer.kind !== 'ok') return undefined;
    const totps = answer.body.totps;
    return (
      Array.isArray(totps) &&
      (totps as unknown[]).some((entry) => isRecord(entry) && entry.verified === true)
    );
  }

  const signedIn = (
    answer: Answer,
    failed: (a: Answer) => ServerSignInFailureReason,
  ): SessionOutcome => {
    if (answer.kind !== 'ok') return fail(failed(answer));
    const session = sessionOf(answer.body);
    return session === undefined ? fail('unavailable') : { kind: 'signed_in', session };
  };

  return Object.freeze({
    name: STYTCH_PROVIDER_NAME,

    async sendEmailCode(email: string): Promise<SendEmailCodeOutcome> {
      const answer = await call(
        'email_code_send',
        'POST',
        '/v1/otps/email/send',
        { email, expiration_minutes: EMAIL_CODE_MINUTES },
        (body) => isToken(body.email_id ?? body.method_id),
      );
      if (answer.kind === 'ok') {
        const id = answer.body.email_id ?? answer.body.method_id;
        return isToken(id)
          ? { kind: 'sent', attempt: new BearerCredential(id) }
          : fail('unavailable');
      }
      // an address the login-only send does not know: the same answer as a known one
      if (
        answer.kind === 'refused' &&
        (answer.status === 404 || (answer.type?.includes('not_found') ?? false))
      ) {
        return { kind: 'sent' };
      }
      return fail(reasonOf(answer));
    },

    async confirmEmailCode(attempt: BearerCredential, code: string): Promise<SessionOutcome> {
      if (!CODE.test(code)) return fail('invalid');
      const answer = await call(
        'email_code_confirm',
        'POST',
        '/v1/otps/authenticate',
        { method_id: attempt.reveal(), code, session_duration_minutes: SESSION_MINUTES },
        holdsSession,
      );
      return signedIn(answer, reasonOf);
    },

    async refresh(sessionToken: BearerCredential): Promise<RefreshOutcome> {
      const answer = await call(
        'session_refresh',
        'POST',
        '/v1/sessions/authenticate',
        { session_token: sessionToken.reveal() },
        holdsSession,
      );
      if (answer.kind === 'ok') {
        const session = sessionOf(answer.body);
        return session === undefined
          ? { kind: 'failed', reason: 'unavailable' }
          : { kind: 'active', session };
      }
      if (
        answer.kind === 'refused' &&
        answer.type !== undefined &&
        (INVALID_ERROR_TYPES.has(answer.type) || EXPIRED_ERROR_TYPES.has(answer.type))
      ) {
        return { kind: 'ended' };
      }
      return { kind: 'failed', reason: 'unavailable' };
    },

    async secondFactorStatus(subject: string): Promise<ServerSecondFactorStatus> {
      if (!isSubject(subject)) return 'unknown';
      const has = await hasAuthenticator(subject);
      return has === undefined ? 'unknown' : has ? 'enrolled' : 'not_enrolled';
    },

    async startEnrolment(subject: string): Promise<StartEnrolmentServerOutcome> {
      if (!isSubject(subject)) return fail('expired');
      const has = await hasAuthenticator(subject);
      if (has === undefined) return fail('unavailable');
      // trust on first use only: re-enrolment is the support path (FIX-SEC-004 D13a)
      if (has) return fail('not_supported');
      const answer = await call(
        'authenticator_enrol',
        'POST',
        '/v1/totps',
        { user_id: subject, expiration_minutes: TOTP_ENROLMENT_MINUTES },
        (body) => enrolmentOf(body).kind === 'started',
      );
      return answer.kind === 'ok' ? enrolmentOf(answer.body) : fail(enrolmentReason(answer));
    },

    async authenticateTotp(
      subject: string,
      sessionToken: BearerCredential,
      code: string,
    ): Promise<SessionOutcome> {
      if (!CODE.test(code)) return fail('invalid');
      if (!isSubject(subject)) return fail('expired');
      const answer = await call(
        'authenticator_confirm',
        'POST',
        '/v1/totps/authenticate',
        // no duration: the factor joins the held session and must not extend it (review note;
        // whether the vendor extends a session without one is checked live, G-SEC-005-1)
        { user_id: subject, totp_code: code, session_token: sessionToken.reveal() },
        holdsSession,
      );
      return signedIn(answer, reasonOf);
    },

    async revoke(sessionToken: BearerCredential): Promise<boolean> {
      const answer = await call('session_revoke', 'POST', '/v1/sessions/revoke', {
        session_token: sessionToken.reveal(),
      });
      if (answer.kind === 'ok') return true;
      // a session the provider no longer knows is ended already
      return (
        answer.kind === 'refused' &&
        answer.type !== undefined &&
        (INVALID_ERROR_TYPES.has(answer.type) || EXPIRED_ERROR_TYPES.has(answer.type))
      );
    },
  });
}
