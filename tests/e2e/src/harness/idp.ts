import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

import type { Page } from '@playwright/test';

import { SERVER_LOG_DIR } from './servers.js';
import {
  type SignInFacts,
  type TestPrincipal,
  agePrincipal,
  mintPrincipal,
  renewPrincipal,
} from './control.js';

/**
 * The test identity provider of the browser suites (FIX-HO-021 D10). It stands in for the vendor
 * behind the sign-in adapter: the browser runs the real adapter (`@fixora/auth-client` Stytch
 * adapter) over a stand-in for the vendor's SDK, and every SDK call is answered here. Sessions are
 * the E2E control server's minted tokens, so the API verifies them with its fake provider and the
 * real pipeline runs the email-verification step (ADR-0014). Passkeys use the browser's own
 * WebAuthn API (a virtual authenticator in the spec); this module only remembers credential ids.
 *
 * It is a stand-in written by us: it proves the adapter and the screens, never the vendor.
 */

interface SimUser {
  readonly email: string;
  password?: string;
  verified: boolean;
  principal?: TestPrincipal;
  passkeys: { id: string }[];
}

interface Failure {
  readonly error: {
    readonly status_code: number;
    readonly error_type: string;
    readonly error_message: string;
  };
}

const fail = (status: number, type: string, message = type): Failure => ({
  error: { status_code: status, error_type: type, error_message: message },
});

/** The stand-in provider's own password policy (test data standing for the provider's, not Fixora's). */
export const SIM_MIN_PASSWORD = 12;
const SENDS_BEFORE_LIMIT = 5;

export class IdentitySimulator {
  private readonly users = new Map<string, SimUser>();
  private readonly byToken = new Map<string, SimUser>();
  private readonly codes = new Map<string, { email: string; code: string }>();
  private readonly resets = new Map<string, { email: string; used: boolean; expired: boolean }>();
  private readonly sends = new Map<string, number>();
  private readonly mail: { kind: 'code' | 'reset'; email: string; value: string }[] = [];
  /** The project setting "Manage user data": while off, creating a password fails closed. */
  manageUserData = true;
  /** The provider is down: every call fails as an outage. */
  down = false;
  /** Names of the calls the browser made, for assertions (never an argument). */
  readonly calls: string[] = [];

  // ---- what a test reads -------------------------------------------------------------------
  /** The latest code "emailed" to an address. */
  lastCode(email: string): string {
    const entry = [...this.mail].reverse().find((m) => m.kind === 'code' && m.email === email);
    if (entry === undefined) throw new Error('no code was sent to that address');
    return entry.value;
  }
  codesSentTo(email: string): number {
    return this.mail.filter((m) => m.kind === 'code' && m.email === email).length;
  }
  /** The latest reset link "emailed" to an address (it carries the token). */
  lastResetLink(email: string): string {
    const entry = [...this.mail].reverse().find((m) => m.kind === 'reset' && m.email === email);
    if (entry === undefined) throw new Error('no reset message was sent to that address');
    return entry.value;
  }
  resetsSentTo(email: string): number {
    return this.mail.filter((m) => m.kind === 'reset' && m.email === email).length;
  }
  tokenOf(link: string): string {
    return new URL(link).searchParams.get('token') ?? '';
  }
  /** Seeds an account the way a past sign-up would have left it. */
  seed(email: string, options: { password?: string; verified: boolean }): void {
    const user: SimUser = {
      email,
      verified: options.verified,
      passkeys: [],
      ...(options.password === undefined ? {} : { password: options.password }),
    };
    this.users.set(email, user);
  }
  isVerified(email: string): boolean | undefined {
    return this.users.get(email)?.verified;
  }
  hasPassword(email: string): boolean {
    return this.users.get(email)?.password !== undefined;
  }
  passkeyCount(email: string): number {
    return this.users.get(email)?.passkeys.length ?? 0;
  }
  expireReset(token: string): void {
    const entry = this.resets.get(token);
    if (entry !== undefined) entry.expired = true;
  }
  /** Makes the signed-in person's sign-in old (the 15-minute rule): the same token, an older time. */
  async ageSignIn(email: string, minutes: number): Promise<void> {
    const principal = this.users.get(email)?.principal;
    if (principal === undefined) throw new Error('that person has not signed in');
    await agePrincipal(principal, minutes);
  }
  principalOf(email: string): TestPrincipal | undefined {
    return this.users.get(email)?.principal;
  }
  /** Lets a test run the sends over the provider's limit. */
  sendLimit(): number {
    return SENDS_BEFORE_LIMIT;
  }

  // ---- what the browser stand-in calls -------------------------------------------------------
  private async session(user: SimUser, facts: SignInFacts) {
    const full = { emailVerified: user.verified, ...facts };
    user.principal =
      user.principal === undefined
        ? await mintPrincipal('homeowner-unverified', full)
        : await renewPrincipal(user.principal, full);
    this.byToken.set(user.principal.token, user);
    return {
      session_token: `st-${randomBytes(6).toString('hex')}`,
      session_jwt: user.principal.token,
      user_id: user.principal.subject,
    };
  }

  private limited(email: string): boolean {
    const count = (this.sends.get(email) ?? 0) + 1;
    this.sends.set(email, count);
    return count > SENDS_BEFORE_LIMIT;
  }

  private userOfJwt(jwt: unknown): SimUser | undefined {
    return typeof jwt === 'string' ? this.byToken.get(jwt) : undefined;
  }

  async handle(op: string, raw: unknown): Promise<unknown> {
    this.calls.push(op);
    const args = (raw ?? {}) as Record<string, unknown>;
    if (this.down) return fail(503, 'service_unavailable');
    switch (op) {
      case 'password.strength': {
        // the provider's own policy, the same for every address
        return String(args.password).length < SIM_MIN_PASSWORD
          ? { valid_password: false, feedback: { warning: 'Use at least 12 characters.' } }
          : { valid_password: true };
      }
      case 'password.setBySession': {
        const user = this.userOfJwt(args.jwt);
        if (user === undefined) return fail(401, 'session_not_found');
        if (!this.manageUserData) return fail(403, 'user_data_management_off');
        // the provider requires a fresh email factor: a session that never proved an address has none
        if (!user.verified) return fail(401, 'session_not_found');
        if (String(args.password).length < SIM_MIN_PASSWORD) {
          return fail(400, 'weak_password', 'Use at least 12 characters.');
        }
        user.password = String(args.password);
        return {};
      }
      case 'otp.send': {
        const email = String(args.email);
        if (this.limited(email)) return fail(429, 'too_many_requests');
        let user = this.users.get(email);
        if (user === undefined) {
          user = { email, verified: false, passkeys: [] };
          this.users.set(email, user);
        }
        const methodId = `otp-${randomUUID()}`;
        const code = String(100_000 + (randomBytes(3).readUIntBE(0, 3) % 900_000));
        this.codes.set(methodId, { email, code });
        this.mail.push({ kind: 'code', email, value: code });
        return { method_id: methodId };
      }
      case 'otp.authenticate': {
        const entry = this.codes.get(String(args.methodId));
        const user = entry === undefined ? undefined : this.users.get(entry.email);
        if (entry === undefined || user === undefined || entry.code !== String(args.code)) {
          return fail(401, 'otp_code_not_found');
        }
        this.codes.delete(String(args.methodId));
        user.verified = true;
        return this.session(user, { factors: ['email_code'], emailVerified: true });
      }
      case 'password.authenticate': {
        const user = this.users.get(String(args.email));
        // a wrong password and an unknown address are one answer
        if (user?.password === undefined || user.password !== String(args.password)) {
          return fail(401, 'unauthorized_credentials');
        }
        return this.session(user, { factors: ['password'] });
      }
      case 'password.resetStart': {
        const email = String(args.email);
        if (this.limited(`reset:${email}`)) return fail(429, 'too_many_requests');
        const user = this.users.get(email);
        if (user === undefined) return fail(404, 'email_not_found');
        const token = randomBytes(24).toString('base64url');
        this.resets.set(token, { email, used: false, expired: false });
        const url = `${String(args.reset_password_redirect_url)}?token=${token}&stytch_token_type=reset_password`;
        this.mail.push({ kind: 'reset', email, value: url });
        return {};
      }
      case 'password.reset': {
        const entry = this.resets.get(String(args.token));
        if (entry === undefined || entry.used) return fail(401, 'unauthorized_credentials');
        if (entry.expired) return fail(401, 'reset_password_token_expired');
        const password = String(args.password);
        if (password.length < SIM_MIN_PASSWORD) {
          return fail(
            400,
            'weak_password',
            'This password is too short. Use at least 12 characters.',
          );
        }
        const user = this.users.get(entry.email);
        if (user === undefined) return fail(401, 'unauthorized_credentials');
        entry.used = true;
        user.password = password;
        user.verified = true; // a reset by email proves the address
        return this.session(user, { factors: ['password'], emailVerified: true });
      }
      case 'session.authenticate':
        return this.userOfJwt(args.jwt) === undefined ? fail(401, 'session_not_found') : {};
      case 'user.get': {
        const user = this.userOfJwt(args.jwt);
        if (user === undefined) return fail(401, 'session_not_found');
        return {
          emails: [{ email: user.email, verified: user.verified }],
          webauthn_registrations: user.passkeys.map((p, index) => ({
            webauthn_registration_id: p.id,
            name: `Passkey ${String(index + 1)}`,
            verified: true,
          })),
        };
      }
      case 'passkey.add': {
        const user = this.userOfJwt(args.jwt);
        if (user === undefined) return fail(401, 'session_not_found');
        user.passkeys.push({ id: String(args.credentialId) });
        return {};
      }
      case 'passkey.remove': {
        const user = this.userOfJwt(args.jwt);
        if (user === undefined) return fail(401, 'session_not_found');
        user.passkeys = user.passkeys.filter((p) => p.id !== String(args.id));
        return {};
      }
      case 'passkey.signIn': {
        const id = String(args.credentialId);
        const user = [...this.users.values()].find((u) => u.passkeys.some((p) => p.id === id));
        if (user === undefined) return fail(401, 'unauthorized_credentials');
        return this.session(user, { factors: ['passkey'] });
      }
      default:
        return fail(400, 'unknown_call');
    }
  }
}

/**
 * Installs the SDK stand-in in a page: `window.__FIXORA_TEST_SDK__` (read by the app only in
 * development) answers the adapter's calls through the simulator. WebAuthn calls go to the browser
 * (a virtual authenticator). The page's session survives a reload through `sessionStorage`, as the
 * vendor's own cookies would.
 */
export async function installIdentityProvider(page: Page, sim: IdentitySimulator): Promise<void> {
  await page.exposeFunction('__idp', (op: string, args: unknown) => sim.handle(op, args));
  await page.addInitScript(() => {
    const KEY = 'e2e-idp-session';
    interface Sess {
      session_token: string;
      session_jwt: string;
      started_at: string;
      user_id: string;
    }
    const w = window as unknown as {
      __idp: (op: string, args?: unknown) => Promise<unknown>;
      __FIXORA_TEST_SDK__?: () => unknown;
    };
    const read = (): Sess | null => {
      try {
        return JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Sess | null;
      } catch {
        return null;
      }
    };
    let session = read();
    const write = (value: Sess | null) => {
      session = value;
      try {
        if (value === null) sessionStorage.removeItem(KEY);
        else sessionStorage.setItem(KEY, JSON.stringify(value));
      } catch {
        // storage blocked: memory only
      }
    };
    const call = async (op: string, args?: unknown) => {
      const answer = (await w.__idp(op, args)) as { error?: Record<string, unknown> };
      if (answer.error !== undefined) throw Object.assign(new Error('provider'), answer.error);
      return answer as Record<string, string>;
    };
    const start = (answer: Record<string, string>) => {
      write({
        session_token: answer.session_token ?? '',
        session_jwt: answer.session_jwt ?? '',
        started_at: new Date().toISOString(),
        user_id: answer.user_id ?? '',
      });
      return {};
    };
    const b64 = (buffer: ArrayBuffer) =>
      btoa(String.fromCharCode(...new Uint8Array(buffer)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    const jwt = () => session?.session_jwt;
    let cachedUser: unknown = null;
    w.__FIXORA_TEST_SDK__ = () => ({
      session: {
        getTokens: () =>
          session === null
            ? null
            : { session_token: session.session_token, session_jwt: session.session_jwt },
        getSync: () =>
          session === null ? null : { started_at: session.started_at, user_id: session.user_id },
        authenticate: async () => {
          await call('session.authenticate', { jwt: jwt() });
          return {};
        },
        revoke: () => {
          write(null);
          cachedUser = null;
          return Promise.resolve({});
        },
      },
      otps: {
        email: {
          loginOrCreate: (email: string) => call('otp.send', { email }),
          send: (email: string) => call('otp.send', { email, jwt: jwt() }),
        },
        authenticate: async (code: string, methodId: string) =>
          start(await call('otp.authenticate', { code, methodId, jwt: jwt() })),
      },
      passwords: {
        strengthCheck: (o: { email: string; password: string }) => call('password.strength', o),
        resetBySession: async (o: { password: string }) => {
          await call('password.setBySession', { jwt: jwt(), password: o.password });
          return {};
        },
        authenticate: async (o: { email: string; password: string }) =>
          start(await call('password.authenticate', o)),
        resetByEmailStart: (o: { email: string; reset_password_redirect_url: string }) =>
          call('password.resetStart', o),
        resetByEmail: async (o: { token: string; password: string }) =>
          start(await call('password.reset', o)),
      },
      user: {
        getSync: () => cachedUser,
        get: async () => {
          cachedUser = await call('user.get', { jwt: jwt() });
          return cachedUser;
        },
        deleteWebauthnRegistration: (id: string) => call('passkey.remove', { id, jwt: jwt() }),
      },
      webauthn: {
        register: async (o: { domain: string }) => {
          const credential = (await navigator.credentials.create({
            publicKey: {
              challenge: crypto.getRandomValues(new Uint8Array(32)),
              rp: { id: o.domain, name: 'Fixora' },
              user: {
                id: crypto.getRandomValues(new Uint8Array(16)),
                name: 'person',
                displayName: 'Person',
              },
              pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
              authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
            },
          })) as PublicKeyCredential | null;
          if (credential === null) throw new DOMException('cancelled', 'NotAllowedError');
          await call('passkey.add', { jwt: jwt(), credentialId: b64(credential.rawId) });
          return {};
        },
        authenticate: async (o: { domain: string }) => {
          const credential = (await navigator.credentials.get({
            publicKey: {
              challenge: crypto.getRandomValues(new Uint8Array(32)),
              rpId: o.domain,
              userVerification: 'preferred',
            },
          })) as PublicKeyCredential | null;
          if (credential === null) throw new DOMException('cancelled', 'NotAllowedError');
          return start(await call('passkey.signIn', { credentialId: b64(credential.rawId) }));
        },
      },
      oauth: {
        google: { start: () => Promise.reject(new Error('not configured')) },
        apple: { start: () => Promise.reject(new Error('not configured')) },
        authenticate: () => Promise.reject(new Error('not configured')),
      },
    });
  });
}

/**
 * The API's own request lines of one correlation id (FIX-HO-020 AC-2): the server half of the
 * telemetry a client report joins to.
 */
export function requestLines(correlationId: string): Record<string, unknown>[] {
  return readFileSync(resolve(SERVER_LOG_DIR, 'api.log'), 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('{') && line.includes(correlationId))
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line.message === 'api request' && line.correlation_id === correlationId);
}

/** Everything the API and the two web servers have written so far (for the AC-08 searches). */
export function serverLogs(): string {
  if (!existsSync(SERVER_LOG_DIR)) return '';
  return readdirSync(SERVER_LOG_DIR)
    .map((name) => readFileSync(resolve(SERVER_LOG_DIR, name), 'utf8'))
    .join('\n');
}
