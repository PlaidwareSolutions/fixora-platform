import type {
  ContentSecurityOrigins,
  OAuthProviderName,
  PasskeyListOutcome,
  RegisterPasskeyOutcome,
  RestoreOutcome,
  SecondFactorOutcome,
  SecondFactorPort,
  SecondFactorStatus,
  SignInFailureReason,
  SignInOutcome,
  SignInProvider,
  SignInRequest,
  StartEnrolmentOutcome,
} from '../port.js';

/**
 * The identity provider's browser adapter (FIX-HO-001 D3; OD-HO-001-04: Stytch, embedded sign-in on
 * Fixora's origin). **The only module in the repository that imports the vendor's browser SDK**
 * (architecture rule `ARCH_VENDOR_SDK_SINGLE_MODULE`); the SDK is loaded on first use, so a client
 * that composes another adapter never downloads it.
 *
 * Methods: email one-time code, password (sign-in; sign-up email first: a code, then the password inside the provider's fresh
 * email-factor window; reset by email), Google and Apple
 * (OAuth redirect to `/auth/callback`), passkey (sign-in, and `registerPasskey` for a signed-in
 * person). Password creation and passkey registration call the SDK's documented `passwords.create`
 * and `webauthn.register`; whether the dashboard needs more than the toggles the owner set
 * ("Manage user data" is off) is unverified until OD-HO-001-03. The credential handed to the API is the SDK's short-lived session JWT as a bearer token
 * (ADR-0013 option A, Accepted 2026-11-03). The SDK keeps its session in its own cookies on Fixora's origin;
 * by default page scripts can read them, which ADR-0013 states and puts to the founder. MFA and
 * step-up screens are Fixora's (ADR-0014, Accepted 2026-11-03). FIX-SEC-004 adds the authenticator-app
 * factor (`secondFactor`: `totps.create`, `totps.authenticate`, `user.get`) and the login-only email
 * send (`createUsers: false`, `otps.email.send`) for the staff console.
 *
 * Unverified against a live project until the owner creates it (OD-HO-001-03): the SDK is typed
 * through the narrow structural interface below, against its documented headless client.
 */

/** The SDK surface this adapter uses, and nothing else. */
interface VendorSession {
  getTokens(): { readonly session_token: string; readonly session_jwt: string } | null;
  /** The local session, with the time it started (ISO 8601). */
  getSync(): { readonly started_at: string; readonly user_id?: string } | null;
  /** Without a duration the provider checks the session and leaves its expiry where it is. */
  authenticate(options?: { session_duration_minutes: number }): Promise<unknown>;
  /** `forceClear` drops the local session even when the provider call fails. */
  revoke(options?: { forceClear?: boolean }): Promise<unknown>;
}

interface VendorClient {
  readonly session: VendorSession;
  readonly otps: {
    readonly email: {
      loginOrCreate(
        email: string,
        options: { expiration_minutes: number },
      ): Promise<{ readonly method_id: string }>;
      /**
       * Sends a code to an existing user only, never creating one: confirmed while a session
       * exists it verifies that session's address (FIX-HO-021); the staff form's login-only send
       * (FIX-SEC-004 D14).
       */
      send(
        email: string,
        options: { expiration_minutes: number },
      ): Promise<{ readonly method_id: string }>;
    };
    authenticate(
      code: string,
      methodId: string,
      options: { session_duration_minutes: number },
    ): Promise<unknown>;
  };
  readonly passwords: {
    /**
     * Sets the password of the signed-in user (documented headless `passwords.resetBySession`); the
     * provider requires a recent email factor on the session. Used for sign-up (after the code) so
     * no account holds a password before its address is proven.
     */
    resetBySession(options: {
      password: string;
      session_duration_minutes: number;
    }): Promise<unknown>;
    /** The provider's own strength check (`passwords.strengthCheck`); Fixora has no password rule. */
    strengthCheck(options: { email: string; password: string }): Promise<{
      readonly valid_password?: boolean;
      readonly feedback?: { readonly warning?: string; readonly suggestions?: readonly string[] };
    }>;
    authenticate(options: {
      email: string;
      password: string;
      session_duration_minutes: number;
    }): Promise<unknown>;
    /** Sends the reset message (documented headless `passwords.resetByEmailStart`). */
    resetByEmailStart(options: {
      email: string;
      reset_password_redirect_url: string;
    }): Promise<unknown>;
    /** Sets the new password with the message's token and starts a session (`passwords.resetByEmail`). */
    resetByEmail(options: {
      token: string;
      password: string;
      session_duration_minutes: number;
    }): Promise<unknown>;
  };
  readonly user: {
    /** The person as the provider last reported it (needs the project's user-data setting). */
    getSync(): VendorUser | null;
    get(): Promise<VendorUser>;
    deleteWebauthnRegistration(id: string): Promise<unknown>;
  };
  readonly oauth: Readonly<
    Record<
      OAuthProviderName,
      { start(options: { login_redirect_url: string; signup_redirect_url: string }): Promise<void> }
    >
  > & {
    authenticate(token: string, options: { session_duration_minutes: number }): Promise<unknown>;
  };
  /** FIX-SEC-004: the authenticator-app factor (documented headless `totps`). */
  readonly totps: {
    create(options: { expiration_minutes: number }): Promise<{
      readonly secret?: unknown;
      readonly qr_code?: unknown;
      readonly recovery_codes?: unknown;
    }>;
    authenticate(options: {
      totp_code: string;
      session_duration_minutes: number;
    }): Promise<unknown>;
  };
  readonly webauthn: {
    /**
     * Adds a passkey to the signed-in user (documented headless `webauthn.register`). No session
     * duration: the person already has a session, and passing one would restart it.
     */
    register(options: { domain: string; is_passkey: boolean }): Promise<unknown>;
    authenticate(options: { domain: string; session_duration_minutes: number }): Promise<unknown>;
  };
}

interface VendorUser {
  readonly emails?: readonly { readonly email?: string; readonly verified?: boolean }[];
  /** FIX-SEC-004: the enrolled authenticators; an unconfirmed one is `verified: false`. */
  readonly totps?: unknown;
  readonly webauthn_registrations?: readonly {
    readonly webauthn_registration_id: string;
    readonly name?: string;
    readonly verified?: boolean;
  }[];
}

interface VendorModule {
  createStytchHeadlessClient(publicToken: string): unknown;
}

/** The origins the app's CSP allows for this provider's API calls (no frame, no script). */
export const CONTENT_SECURITY_ORIGINS: ContentSecurityOrigins = Object.freeze({
  connect: Object.freeze([
    'https://api.stytch.com',
    'https://test.stytch.com',
    'https://web.stytch.com',
  ]),
  frame: Object.freeze([]),
  script: Object.freeze([]),
});

export interface StytchSignInOptions {
  /** The project's public token: designed for browsers, not a secret (`PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN`). */
  readonly publicToken: string;
  /**
   * The session lifetime the client asks for, in minutes: the founder's 30 days for homeowners
   * (OD-HO-001-04 item 7), passed by the composing app; the provider caps it.
   */
  readonly sessionMinutes: number;
  /**
   * The passkey relying-party domain: the app's host name. A function is read only when a passkey
   * is used, so a server render (no `window`) can compose the provider.
   */
  readonly passkeyDomain: string | (() => string);
  /**
   * The absolute URL of the app's reset page, which the reset message links to. A function is read
   * only when a reset is asked for (a server render has no `window`).
   */
  readonly resetPasswordUrl?: string | (() => string);
  /** Told when sign-out could not revoke the session at the provider (the local session is cleared anyway). */
  readonly onRevokeFailed?: () => void;
  /**
   * Whether the email-code step may create a provider user for an address it does not know
   * (`true`, the homeowner app's sign-up) or only sends to an existing user (`false`, the staff
   * console: FIX-SEC-004 D14, FIX-OPSW-001 M-1). With `false` an unknown address answers exactly as
   * a known one does (no account enumeration) and its code is then refused as `invalid`.
   */
  readonly createUsers?: boolean;
  /** Test seam: the clock. */
  readonly now?: () => number;
  /** Test seam: the loaded SDK. */
  readonly load?: () => Promise<VendorModule>;
}

const PUBLIC_TOKEN = /^public-token-(test|live)-[A-Za-z0-9-]{8,128}$/;
const EMAIL_CODE_MINUTES = 10;
/** How long a started, unconfirmed authenticator enrolment stays usable: an implementation bound (D12). */
const TOTP_ENROLMENT_MINUTES = 10;
const TOTP_CODE = /^\d{6}$/;
const QR_DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** Implementation bounds on what the provider returns; not policy. */
const MAX_SECRET_LENGTH = 256;
const MAX_RECOVERY_CODES = 32;

const typeOf = (error: unknown): unknown =>
  typeof error === 'object' && error !== null
    ? (error as { error_type?: unknown }).error_type
    : undefined;

/** An address the provider does not know, answered by the login-only send (unverified live). */
function isUnknownAddress(error: unknown): boolean {
  const type = typeOf(error);
  return statusOf(error) === 404 || (typeof type === 'string' && type.includes('not_found'));
}

/**
 * Why an enrolment could not start. It carries no input of the person, so a refusal that is not
 * about the session or the rate is the project not offering the factor (Part 2 not done): fail
 * closed with `not_supported`, never "check what you entered" (FIX-SEC-004 M6; unverified live).
 */
function enrolmentReason(error: unknown): SignInFailureReason {
  const status = statusOf(error);
  const type = typeOf(error);
  if (status === 429) return 'rate_limited';
  if (status === 401 || (typeof type === 'string' && type.includes('session'))) return 'expired';
  if (typeof status === 'number' && status >= 400 && status < 500) return 'not_supported';
  return reasonOf(error);
}

function enrolmentOf(answer: {
  readonly secret?: unknown;
  readonly qr_code?: unknown;
  readonly recovery_codes?: unknown;
}): StartEnrolmentOutcome {
  const { secret, qr_code: qr, recovery_codes: codes } = answer;
  if (typeof secret !== 'string' || secret === '' || secret.length > MAX_SECRET_LENGTH) {
    return { kind: 'failed', reason: 'unavailable' };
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
  return {
    kind: 'started',
    enrolment: Object.freeze({
      secret,
      ...(qrImage === undefined ? {} : { qrImage }),
      recoveryCodes: Object.freeze(recoveryCodes),
    }),
  };
}

const DEPLOYMENT_ERROR = /domain|origin|redirect|public_token|project|sdk|cors/i;

function statusOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null
    ? (error as { status_code?: unknown }).status_code
    : undefined;
}

function reasonOf(error: unknown): SignInFailureReason {
  const status =
    typeof error === 'object' && error !== null
      ? (error as { status_code?: unknown }).status_code
      : undefined;
  const type =
    typeof error === 'object' && error !== null
      ? (error as { error_type?: unknown }).error_type
      : undefined;
  if (status === 429) return 'rate_limited';
  if (type === 'weak_password') return 'weak_password';
  if (typeof type === 'string' && type.includes('expired')) return 'expired';
  // a project or deployment problem (an origin or redirect URL the dashboard does not authorise, a
  // wrong public token) is the app's fault, never "check what you entered"; the error type names
  // are from Stytch's public reference and are unverified against a live project
  if (typeof type === 'string' && DEPLOYMENT_ERROR.test(type)) return 'unavailable';
  if ((status === 401 || status === 403) && typeof type !== 'string') return 'unavailable';
  if (typeof status === 'number' && status >= 400 && status < 500) return 'invalid';
  if (error instanceof DOMException && error.name === 'NotAllowedError') return 'cancelled';
  return 'unavailable';
}

/**
 * A failure as the screens see it. For a weak password the provider's own words travel as `detail`
 * (Fixora has no password rule, OD-HO-021-03), unless they would repeat the password.
 */
function failed(error: unknown, secret?: string): SignInOutcome {
  const reason = reasonOf(error);
  if (reason !== 'weak_password') return { kind: 'failed', reason };
  const message =
    typeof error === 'object' && error !== null
      ? (error as { error_message?: unknown }).error_message
      : undefined;
  const safe =
    typeof message === 'string' &&
    message.length > 0 &&
    message.length <= 300 &&
    (secret === undefined || secret === '' || !message.includes(secret));
  return safe ? { kind: 'failed', reason, detail: message } : { kind: 'failed', reason };
}

export function createStytchSignInProvider(options: StytchSignInOptions): SignInProvider {
  if (!PUBLIC_TOKEN.test(options.publicToken)) {
    throw new TypeError(
      'createStytchSignInProvider: the public token is not a provider public token',
    );
  }
  const load: () => Promise<VendorModule> =
    options.load ?? (() => import('@stytch/vanilla-js/headless'));
  let client: Promise<VendorClient> | undefined;
  let methodId: string | undefined;
  /** The login-only send found no user for the address (D14); never told to the person. */
  let unknownAddress = false;
  const createUsers = options.createUsers ?? true;
  /** The address in play on this page, in memory only; the provider's own session is the fallback. */
  let knownEmail: string | undefined;
  let loaded: VendorClient | undefined;
  const vendor = (): Promise<VendorClient> => {
    client ??= load().then((module) => {
      loaded = module.createStytchHeadlessClient(options.publicToken) as VendorClient;
      return loaded;
    });
    return client;
  };
  // the duration is asked for only when a session is created: restoring never extends it, so a
  // homeowner session ends 30 days after sign-in however often it is used (decision B of the
  // FIX-HO-001 review, adopted under the owner's 2026-11-03 rule)
  const minutes = { session_duration_minutes: options.sessionMinutes };
  const now = options.now ?? Date.now;
  const passkeyDomain = (): string =>
    typeof options.passkeyDomain === 'function' ? options.passkeyDomain() : options.passkeyDomain;
  const resetUrl = (): string | undefined =>
    typeof options.resetPasswordUrl === 'function'
      ? options.resetPasswordUrl()
      : options.resetPasswordUrl;
  const maxAgeMs = options.sessionMinutes * 60_000;
  /** The absolute cap, counted from the session's start: an older session is ended here. */
  const beyondCap = (sdk: VendorClient): boolean => {
    const started = Date.parse(sdk.session.getSync()?.started_at ?? '');
    return Number.isNaN(started) || now() - started > maxAgeMs;
  };
  async function end(sdk: VendorClient): Promise<void> {
    try {
      await sdk.session.revoke({ forceClear: true });
    } catch {
      options.onRevokeFailed?.(); // forceClear has dropped the local session; the provider may still hold it
    }
  }

  async function signIn(request: SignInRequest): Promise<SignInOutcome> {
    // the address in play belongs to the request that named it: any other request starts clean, so
    // a stale address of an earlier attempt is never offered a code later
    if (
      !(request.method === 'email_code' && request.step === 'confirm') &&
      !(request.method === 'password' && request.step === 'set_password')
    ) {
      knownEmail = undefined;
      methodId = undefined; // a code issued for an earlier request is not confirmable by a later one
    }
    try {
      const sdk = await vendor();
      switch (request.method) {
        case 'email_code':
          if (request.step === 'send') {
            knownEmail = request.email;
            unknownAddress = false;
            const sendOptions = { expiration_minutes: EMAIL_CODE_MINUTES };
            if (request.attach !== true && createUsers) {
              methodId = (await sdk.otps.email.loginOrCreate(request.email, sendOptions)).method_id;
              return { kind: 'code_sent' };
            }
            try {
              methodId = (await sdk.otps.email.send(request.email, sendOptions)).method_id;
            } catch (error) {
              // only the staff form's login-only send hides an unknown address (FIX-SEC-004 D14);
              // the pending screen's attach send keeps its own errors
              if (request.attach === true || !isUnknownAddress(error)) throw error;
              // the same answer as for a known address: the code step then fails as `invalid`
              methodId = undefined;
              unknownAddress = true;
            }
            return { kind: 'code_sent' };
          }
          if (unknownAddress) return { kind: 'failed', reason: 'invalid' };
          if (methodId === undefined) return { kind: 'failed', reason: 'expired' };
          await sdk.otps.authenticate(request.code, methodId, minutes);
          methodId = undefined;
          return { kind: 'signed_in' };
        case 'password':
          switch (request.step) {
            case 'sign_up': {
              // email first: only a code is sent, and the same call serves a known and a new
              // address; no password exists until the code has been confirmed (see set_password)
              knownEmail = request.email;
              methodId = (
                await sdk.otps.email.loginOrCreate(request.email, {
                  expiration_minutes: EMAIL_CODE_MINUTES,
                })
              ).method_id;
              return { kind: 'code_sent' };
            }
            case 'set_password': {
              if (sdk.session.getTokens() === null || beyondCap(sdk)) {
                return { kind: 'failed', reason: 'expired' };
              }
              const email = accountAddress();
              // the provider's own strength check first, for every address (OD-HO-021-03)
              if (email !== undefined) {
                const check = await sdk.passwords.strengthCheck({
                  email,
                  password: request.password,
                });
                if (check.valid_password === false) {
                  const detail = [check.feedback?.warning, ...(check.feedback?.suggestions ?? [])]
                    .filter((part): part is string => typeof part === 'string' && part !== '')
                    .join(' ');
                  const safe =
                    detail !== '' && detail.length <= 300 && !detail.includes(request.password);
                  return safe
                    ? { kind: 'failed', reason: 'weak_password', detail }
                    : { kind: 'failed', reason: 'weak_password' };
                }
              }
              try {
                await sdk.passwords.resetBySession({ password: request.password, ...minutes });
              } catch (error) {
                const outcome = failed(error, request.password);
                // the provider no longer accepts the email factor as fresh: start the sign-up again
                if (outcome.kind === 'failed' && outcome.reason === 'invalid') {
                  // 401: the session or its email factor is no longer fresh; anything else the
                  // person cannot fix by retyping fails closed
                  return {
                    kind: 'failed',
                    reason: statusOf(error) === 401 ? 'expired' : 'unavailable',
                  };
                }
                return outcome;
              }
              return { kind: 'signed_in' };
            }
            case 'reset_start': {
              const redirect = resetUrl();
              if (redirect === undefined) return { kind: 'failed', reason: 'not_supported' };
              try {
                await sdk.passwords.resetByEmailStart({
                  email: request.email,
                  reset_password_redirect_url: redirect,
                });
              } catch (error) {
                // an unknown address must answer like a known one: only a limit or an outage shows
                const reason = reasonOf(error);
                if (reason === 'rate_limited' || reason === 'unavailable') {
                  return { kind: 'failed', reason };
                }
              }
              return { kind: 'reset_sent' };
            }
            case 'reset_complete':
              try {
                await sdk.passwords.resetByEmail({
                  token: request.token,
                  password: request.password,
                  ...minutes,
                });
              } catch (error) {
                const outcome = failed(error, request.password);
                // a token the provider no longer knows is spent or expired: one stable state
                return outcome.kind === 'failed' && outcome.reason === 'invalid'
                  ? { kind: 'failed', reason: 'expired' }
                  : outcome;
              }
              return { kind: 'signed_in' };
            default:
              knownEmail = request.email;
              await sdk.passwords.authenticate({
                email: request.email,
                password: request.password,
                ...minutes,
              });
              return { kind: 'signed_in' };
          }
        case 'oauth': {
          if (request.step === 'start') {
            await sdk.oauth[request.provider].start({
              login_redirect_url: request.callbackUrl,
              signup_redirect_url: request.callbackUrl,
            });
            return { kind: 'redirecting' };
          }
          const token = new URLSearchParams(request.search).get('token');
          if (token === null || token === '') return { kind: 'failed', reason: 'invalid' };
          await sdk.oauth.authenticate(token, minutes);
          return { kind: 'signed_in' };
        }
        case 'passkey':
          await sdk.webauthn.authenticate({ domain: passkeyDomain(), ...minutes });
          return { kind: 'signed_in' };
        case 'fixture':
          return { kind: 'failed', reason: 'not_supported' };
      }
    } catch (error) {
      return failed(
        error,
        request.method === 'password' && 'password' in request ? request.password : undefined,
      );
    }
  }

  /** The provider session's own address first (it is the one a code verifies); the page's as a fallback. */
  function accountAddress(): string | undefined {
    if (loaded !== undefined) {
      try {
        const emails = loaded.user.getSync()?.emails ?? [];
        const pick = emails.find((entry) => entry.verified !== true) ?? emails[0];
        if (typeof pick?.email === 'string' && pick.email !== '') return pick.email;
      } catch {
        // the user data is not available (the project setting is off): fall back
      }
    }
    return knownEmail;
  }

  /** A live session of this person, inside the cap; a second-factor call never starts one. */
  const live = (sdk: VendorClient): boolean => sdk.session.getTokens() !== null && !beyondCap(sdk);

  async function totpCode(code: string): Promise<SecondFactorOutcome> {
    if (!TOTP_CODE.test(code)) return { kind: 'failed', reason: 'invalid' };
    try {
      const sdk = await vendor();
      if (!live(sdk)) return { kind: 'failed', reason: 'expired' };
      // the factor is added to the session the person holds; its start time does not move
      await sdk.totps.authenticate({ totp_code: code, ...minutes });
      return { kind: 'verified' };
    } catch (error) {
      return { kind: 'failed', reason: reasonOf(error) };
    }
  }

  /** Whether the person has a verified authenticator; an unverified (started) one does not count. */
  async function hasAuthenticator(sdk: VendorClient): Promise<boolean> {
    const totps = (await sdk.user.get())?.totps;
    return (
      Array.isArray(totps) &&
      (totps as unknown[]).some(
        (entry) =>
          typeof entry === 'object' &&
          entry !== null &&
          (entry as { verified?: unknown }).verified === true,
      )
    );
  }

  const secondFactor: SecondFactorPort = Object.freeze({
    async status(): Promise<SecondFactorStatus> {
      try {
        const sdk = await vendor();
        if (!live(sdk)) return 'unknown';
        return (await hasAuthenticator(sdk)) ? 'enrolled' : 'not_enrolled';
      } catch {
        return 'unknown';
      }
    },
    async startEnrolment(): Promise<StartEnrolmentOutcome> {
      try {
        const sdk = await vendor();
        if (!live(sdk)) return { kind: 'failed', reason: 'expired' };
        // trust on first use only: a person who has an authenticator re-enrols through support,
        // never from a session (HIGH review m-1); the screen then asks for the existing code
        if (await hasAuthenticator(sdk)) return { kind: 'failed', reason: 'not_supported' };
        return enrolmentOf(await sdk.totps.create({ expiration_minutes: TOTP_ENROLMENT_MINUTES }));
      } catch (error) {
        return { kind: 'failed', reason: enrolmentReason(error) };
      }
    },
    confirmEnrolment: totpCode,
    challenge: totpCode,
  });

  return Object.freeze({
    name: 'stytch',
    secondFactor,
    methods: Object.freeze(['email_code', 'password', 'oauth', 'passkey'] as const),
    oauthProviders: Object.freeze(['google', 'apple'] as const),
    contentSecurityOrigins: CONTENT_SECURITY_ORIGINS,
    async restore(): Promise<RestoreOutcome> {
      try {
        const sdk = await vendor();
        if (sdk.session.getTokens() === null) return 'signed_out';
        if (beyondCap(sdk)) {
          await end(sdk);
          return 'signed_out';
        }
        await sdk.session.authenticate();
        return 'signed_in';
      } catch (error) {
        return reasonOf(error) === 'unavailable' ? 'unavailable' : 'signed_out';
      }
    },
    signIn,
    async registerPasskey(): Promise<RegisterPasskeyOutcome> {
      try {
        const sdk = await vendor();
        // registration needs a live session of the person it is for; never start one here
        if (sdk.session.getTokens() === null || beyondCap(sdk)) {
          return { kind: 'failed', reason: 'invalid' };
        }
        await sdk.webauthn.register({ domain: passkeyDomain(), is_passkey: true });
        return { kind: 'registered' };
      } catch (error) {
        return { kind: 'failed', reason: reasonOf(error) };
      }
    },
    async listPasskeys(): Promise<PasskeyListOutcome> {
      try {
        const sdk = await vendor();
        if (sdk.session.getTokens() === null || beyondCap(sdk)) {
          return { kind: 'failed', reason: 'invalid' };
        }
        const user = await sdk.user.get();
        const passkeys = (user.webauthn_registrations ?? [])
          .filter((entry) => entry.verified !== false)
          .map((entry, index) => ({
            id: entry.webauthn_registration_id,
            label:
              typeof entry.name === 'string' && entry.name !== ''
                ? entry.name
                : `Passkey ${String(index + 1)}`,
          }));
        return { kind: 'listed', passkeys };
      } catch (error) {
        return { kind: 'failed', reason: reasonOf(error) };
      }
    },
    async removePasskey(id: string): Promise<RegisterPasskeyOutcome> {
      try {
        const sdk = await vendor();
        if (sdk.session.getTokens() === null || beyondCap(sdk)) {
          return { kind: 'failed', reason: 'invalid' };
        }
        await sdk.user.deleteWebauthnRegistration(id);
        return { kind: 'registered' };
      } catch (error) {
        return { kind: 'failed', reason: reasonOf(error) };
      }
    },
    accountEmail: accountAddress,
    subject(): string | undefined {
      // the SDK's local session is read synchronously once the SDK has loaded; before that, unknown
      if (loaded === undefined) return undefined;
      const id = loaded.session.getSync()?.user_id;
      return typeof id === 'string' && id !== '' ? id : undefined;
    },
    async credential() {
      const sdk = await vendor();
      if (sdk.session.getTokens() === null) return undefined;
      if (beyondCap(sdk)) {
        await end(sdk); // a tab left open past the cap is signed out on its next request
        return undefined;
      }
      return sdk.session.getTokens()?.session_jwt;
    },
    async signOut() {
      methodId = undefined;
      unknownAddress = false;
      knownEmail = undefined;
      try {
        await end(await vendor());
      } catch {
        options.onRevokeFailed?.(); // the SDK did not load: nothing local to clear
      }
    },
  });
}
