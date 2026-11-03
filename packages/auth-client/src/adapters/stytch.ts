import type {
  ContentSecurityOrigins,
  OAuthProviderName,
  RestoreOutcome,
  SignInFailureReason,
  SignInOutcome,
  SignInProvider,
  SignInRequest,
} from '../port.js';

/**
 * The identity provider's browser adapter (FIX-HO-001 D3; OD-HO-001-04: Stytch, embedded sign-in on
 * Fixora's origin). **The only module in the repository that imports the vendor's browser SDK**
 * (architecture rule `ARCH_VENDOR_SDK_SINGLE_MODULE`); the SDK is loaded on first use, so a client
 * that composes another adapter never downloads it.
 *
 * Methods: email one-time code, password, Google and Apple (OAuth redirect to `/auth/callback`),
 * passkey. The credential handed to the API is the SDK's short-lived session JWT as a bearer token
 * (ADR-0013 option A, Accepted 2026-11-03). The SDK keeps its session in its own cookies on Fixora's origin;
 * by default page scripts can read them, which ADR-0013 states and puts to the founder. MFA and
 * step-up screens are Fixora's (ADR-0014, Accepted 2026-11-03) and are not built here.
 *
 * Unverified against a live project until the owner creates it (OD-HO-001-03): the SDK is typed
 * through the narrow structural interface below, against its documented headless client.
 */

/** The SDK surface this adapter uses, and nothing else. */
interface VendorSession {
  getTokens(): { readonly session_token: string; readonly session_jwt: string } | null;
  authenticate(options: { session_duration_minutes: number }): Promise<unknown>;
  revoke(): Promise<unknown>;
}

interface VendorClient {
  readonly session: VendorSession;
  readonly otps: {
    readonly email: {
      loginOrCreate(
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
    authenticate(options: {
      email: string;
      password: string;
      session_duration_minutes: number;
    }): Promise<unknown>;
  };
  readonly oauth: Readonly<
    Record<
      OAuthProviderName,
      { start(options: { login_redirect_url: string; signup_redirect_url: string }): Promise<void> }
    >
  > & {
    authenticate(token: string, options: { session_duration_minutes: number }): Promise<unknown>;
  };
  readonly webauthn: {
    authenticate(options: { domain: string; session_duration_minutes: number }): Promise<unknown>;
  };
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
  /** The passkey relying-party domain: the app's host name. */
  readonly passkeyDomain: string;
  /** Test seam: the loaded SDK. */
  readonly load?: () => Promise<VendorModule>;
}

const PUBLIC_TOKEN = /^public-token-(test|live)-[A-Za-z0-9-]{8,128}$/;
const EMAIL_CODE_MINUTES = 10;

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
  if (typeof type === 'string' && type.includes('expired')) return 'expired';
  if (typeof status === 'number' && status >= 400 && status < 500) return 'invalid';
  if (error instanceof DOMException && error.name === 'NotAllowedError') return 'cancelled';
  return 'unavailable';
}

const failed = (error: unknown): SignInOutcome => ({ kind: 'failed', reason: reasonOf(error) });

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
  const vendor = (): Promise<VendorClient> => {
    client ??= load().then(
      (module) => module.createStytchHeadlessClient(options.publicToken) as VendorClient,
    );
    return client;
  };
  const minutes = { session_duration_minutes: options.sessionMinutes };

  async function signIn(request: SignInRequest): Promise<SignInOutcome> {
    try {
      const sdk = await vendor();
      switch (request.method) {
        case 'email_code':
          if (request.step === 'send') {
            methodId = (
              await sdk.otps.email.loginOrCreate(request.email, {
                expiration_minutes: EMAIL_CODE_MINUTES,
              })
            ).method_id;
            return { kind: 'code_sent' };
          }
          if (methodId === undefined) return { kind: 'failed', reason: 'expired' };
          await sdk.otps.authenticate(request.code, methodId, minutes);
          methodId = undefined;
          return { kind: 'signed_in' };
        case 'password':
          await sdk.passwords.authenticate({
            email: request.email,
            password: request.password,
            ...minutes,
          });
          return { kind: 'signed_in' };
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
          await sdk.webauthn.authenticate({ domain: options.passkeyDomain, ...minutes });
          return { kind: 'signed_in' };
        case 'fixture':
          return { kind: 'failed', reason: 'not_supported' };
      }
    } catch (error) {
      return failed(error);
    }
  }

  return Object.freeze({
    name: 'stytch',
    methods: Object.freeze(['email_code', 'password', 'oauth', 'passkey'] as const),
    oauthProviders: Object.freeze(['google', 'apple'] as const),
    contentSecurityOrigins: CONTENT_SECURITY_ORIGINS,
    async restore(): Promise<RestoreOutcome> {
      try {
        const sdk = await vendor();
        if (sdk.session.getTokens() === null) return 'signed_out';
        await sdk.session.authenticate(minutes);
        return 'signed_in';
      } catch (error) {
        return reasonOf(error) === 'unavailable' ? 'unavailable' : 'signed_out';
      }
    },
    signIn,
    async credential() {
      const sdk = await vendor();
      return sdk.session.getTokens()?.session_jwt;
    },
    async signOut() {
      methodId = undefined;
      try {
        const sdk = await vendor();
        await sdk.session.revoke();
      } catch {
        // the SDK clears its local session on revoke; a provider outage never keeps the person signed in
      }
    },
  });
}
