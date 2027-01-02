import { createHash } from 'node:crypto';

import type { BearerCredential } from '../credential.js';
import { STAFF_SESSION_MAX_AGE_MS } from '../recent.js';
import { assertCookieName, clearedCookie, readCookie, sessionCookie } from './cookie.js';
import { applicationOrigin, sameOriginRequest } from './origin.js';
import type { ProviderSession, ServerSignInFailureReason, ServerSignInProvider } from './port.js';
import {
  type SessionEntry,
  type SessionStoreLike,
  type StoreEntry,
  createSessionStore,
  storeDigest,
} from './store.js';

/**
 * The staff backend-for-frontend (FIX-SEC-005; ADR-0013 option C amendment of 2026-11-07), framework
 * neutral: Web `Request` in, `Response` out, so a Next.js route handler only hands the request over.
 *
 * - `session(request)` serves the application's own sign-in routes under `/session`: the state, the
 *   email code, the authenticator and sign-out. The provider session stays on the server; the browser
 *   receives an HttpOnly cookie that names a store entry (D4, D5).
 * - `forward(request)` serves `/api/v1/*` on the application origin: an operation of the declared
 *   list goes to `fixora-api` server to server with `Authorization: Bearer <session JWT>` (D3, D8).
 *   The API, its CORS policy and its lack of CSRF controls do not change. An operation declared a
 *   stream is passed through as it arrives (FIX-OPSW-014 D-11): the bearer it was opened with is the
 *   one the API authenticated, the API ends it at its own lifetime, and it ends here when the browser
 *   leaves or the session it was opened under ends.
 *
 * The layer grants nothing: the API authenticates the bearer and applies the factor, age and recency
 * rules (ADR-0014). It refuses only transport faults: a foreign origin (D6), an operation the app does
 * not call, a malformed or oversized body. It logs nothing, and no token, code, secret, address or
 * provider answer appears in a response, a header it sets or an error (D13).
 */

/** One operation the forwarder may carry: the contract's method and path template. */
export interface ForwardedOperation {
  readonly method: string;
  /** The contract path, `/api/v1/...` with `{name}` parameters. */
  readonly path: string;
  /**
   * A status stream (`x-fixora-stream: sse`, a GET): its 200 answer is passed to the browser as it
   * arrives instead of being read whole (FIX-OPSW-014 D-11). Every other answer of the operation, and
   * every other operation, is read whole as before.
   */
  readonly stream?: boolean;
}

export interface StaffSessionLayerOptions {
  readonly provider: ServerSignInProvider;
  /** The exact public origin of the application (D7). */
  readonly origin: string;
  /** `__Host-` cookie name of this application (D5). */
  readonly cookieName: string;
  /** The API origin the server calls. */
  readonly apiOrigin: string;
  /** The only operations forwarded (D8). */
  readonly operations: readonly ForwardedOperation[];
  readonly store?: SessionStoreLike;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

export interface StaffSessionLayer {
  session(request: Request): Promise<Response>;
  forward(request: Request): Promise<Response>;
}

/** The base path of the sign-in routes. */
export const SESSION_PATH = '/session';
/** How long an email code waits (the adapter's existing email-code bound, ten minutes). */
export const PENDING_SIGN_IN_MS = 10 * 60 * 1000;
/** Renew the bearer when it is older than this; below the vendor's five-minute JWT (D3). Not a policy. */
export const BEARER_RENEW_MS = 4 * 60 * 1000;
/** Implementation bounds; not policy (D8). */
export const MAX_FORWARDED_BODY_BYTES = 64 * 1024;
export const MAX_SESSION_BODY_BYTES = 4 * 1024;
/** The most of an API answer the forwarder reads; larger is refused as unavailable. Not a policy. */
export const MAX_UPSTREAM_BODY_BYTES = 1024 * 1024;
export const UPSTREAM_TIMEOUT_MS = 15_000;
/**
 * The most forwarded streams one session holds open at a time (a few screens in a few tabs); another
 * is refused until one ends. An implementation bound, so that one browser cannot spend the API's
 * per-process stream cap; not a policy.
 */
export const MAX_STREAMS_PER_SESSION = 8;

const CODE = /^\d{6}$/;
const MAX_EMAIL_LENGTH = 254;
const EMAIL = /^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+$/u;

const FORWARDED_REQUEST_HEADERS = Object.freeze([
  'accept',
  'content-type',
  'x-request-id',
  'x-correlation-id',
  'x-fixora-client',
  'x-fixora-client-version',
  'x-fixora-build-id',
  'idempotency-key',
]);
const RETURNED_RESPONSE_HEADERS = Object.freeze([
  'content-type',
  'x-request-id',
  'x-correlation-id',
  'idempotency-replayed',
  'retry-after',
]);
const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const EVENT_STREAM = /^text\/event-stream\s*(;|$)/i;
const EVENT_STREAM_CONTENT_TYPE = 'text/event-stream; charset=utf-8';

interface Failed {
  readonly outcome: 'failed';
  readonly reason: ServerSignInFailureReason;
}
const failed = (reason: ServerSignInFailureReason): Failed => ({ outcome: 'failed', reason });

function baseHeaders(): Headers {
  return new Headers({
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
}

function json(status: number, body: unknown, setCookie?: string): Response {
  const headers = baseHeaders();
  headers.set('content-type', 'application/json; charset=utf-8');
  if (setCookie !== undefined) headers.append('set-cookie', setCookie);
  return new Response(JSON.stringify(body), { status, headers });
}

/** An error in the API's own envelope, with one of the API's own transport codes. */
function apiError(status: number, code: string, retryable: boolean, setCookie?: string): Response {
  return json(status, { error: { code, message: 'Refused.', retryable, details: {} } }, setCookie);
}

/** Reads a body of at most `limit` bytes; `undefined` when it is larger or cannot be read. */
async function readBody(message: Request | Response, limit: number): Promise<string | undefined> {
  const declared = message.headers.get('content-length');
  if (declared !== null && !(Number(declared) <= limit)) return undefined;
  if (message.body === null) return '';
  const reader: ReadableStreamDefaultReader<Uint8Array> = message.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }
      chunks.push(value);
    }
  } catch {
    return undefined;
  }
  return Buffer.concat(chunks).toString('utf8');
}

function isJsonContent(request: Request): boolean {
  const type = request.headers.get('content-type');
  return type !== null && /^application\/json(\s*;\s*charset=utf-8)?$/i.test(type.trim());
}

/** A JSON object body with exactly the given string keys, or `undefined`. */
function closedBody(text: string, keys: readonly string[]): Record<string, string> | undefined {
  let parsed: unknown;
  try {
    parsed = text === '' ? {} : JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  const present = Object.keys(record);
  if (present.length !== keys.length || !keys.every((key) => present.includes(key))) {
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = record[key];
    if (typeof value !== 'string') return undefined;
    out[key] = value;
  }
  return out;
}

function templateMatcher(operation: ForwardedOperation): (method: string, path: string) => boolean {
  if (!operation.path.startsWith('/api/v1/') || !/^[A-Za-z0-9/{}_.-]+$/.test(operation.path)) {
    throw new TypeError('staff session: a forwarded operation path must be a contract path');
  }
  const pattern = new RegExp(
    `^${operation.path
      .split(/(\{[^}]+\})/)
      .map((part) => (/^\{[^}]+\}$/.test(part) ? '[^/]+' : part.replace(/[.]/g, '\\.')))
      .join('')}$`,
  );
  const method = operation.method.toUpperCase();
  return (m, p) => m === method && pattern.test(p);
}

/** An opaque, stable per-person value for the browser (D11): never the provider's id itself. */
function personOf(subject: string): string {
  return createHash('sha256').update(`fixora-staff-person:${subject}`).digest('base64url');
}

export function createStaffSessionLayer(options: StaffSessionLayerOptions): StaffSessionLayer {
  const origin = applicationOrigin(options.origin);
  const apiOrigin = applicationOrigin(options.apiOrigin);
  assertCookieName(options.cookieName);
  const cookieName = options.cookieName;
  const provider = options.provider;
  const store =
    options.store ?? createSessionStore(options.now === undefined ? {} : { now: options.now });
  const now = options.now ?? Date.now;
  const http = options.fetch ?? fetch;
  const operations = options.operations.map((operation) => {
    const stream: unknown = operation.stream;
    if (stream !== undefined && typeof stream !== 'boolean') {
      throw new TypeError("staff session: a forwarded operation's stream is a boolean when given");
    }
    if (stream === true && operation.method.toUpperCase() !== 'GET') {
      throw new TypeError('staff session: a forwarded stream operation is a GET');
    }
    return { matches: templateMatcher(operation), stream: stream === true };
  });
  /** The open streams of each session, by the store digest of its key: ended with the session. */
  const streams = new Map<string, Set<AbortController>>();
  function endStreams(key: string): void {
    const id = storeDigest(key);
    // the abort ends each stream's read, which forgets it (and its timer) by itself
    for (const open of [...(streams.get(id) ?? [])]) open.abort();
    streams.delete(id);
  }
  /** One renewal at a time per session, by the store digest of its key (calls share it). */
  const renewing = new Map<string, Promise<Renewal>>();

  const cleared = (): string => clearedCookie(cookieName);
  const secondsLeft = (endsAt: number): number => Math.max(1, Math.floor((endsAt - now()) / 1000));

  /** The session's end: its start (never later than now) plus the staff limit. */
  function endOf(session: ProviderSession): number {
    return Math.min(session.startedAt, now()) + STAFF_SESSION_MAX_AGE_MS;
  }

  async function entryOf(
    request: Request,
  ): Promise<{ key: string; entry: StoreEntry | undefined } | undefined> {
    const key = readCookie(request.headers.get('cookie'), cookieName);
    return key === undefined ? undefined : { key, entry: await store.get(key) };
  }

  type Renewal =
    | { readonly kind: 'live'; readonly entry: SessionEntry }
    | { readonly kind: 'ended' }
    | { readonly kind: 'unavailable'; readonly entry: SessionEntry };

  /**
   * Renews the bearer through the provider when `force` or when it is older than the bound. `ended`
   * when the provider says the session ended (the entry is removed); `unavailable`, with the old
   * entry, when the provider could not answer.
   */
  function renew(key: string, entry: SessionEntry, force: boolean): Promise<Renewal> {
    if (!force && now() - entry.bearerAt < BEARER_RENEW_MS) {
      return Promise.resolve({ kind: 'live', entry });
    }
    // keyed by the store's digest of the cookie value, and registered before the call starts, so a
    // provider that throws at once can never leave a settled renewal behind (review note)
    const id = storeDigest(key);
    const running = renewing.get(id);
    if (running !== undefined) return running;
    const task: Promise<Renewal> = Promise.resolve()
      .then(async (): Promise<Renewal> => {
        // only the provider's failure is "unavailable"; a store that cannot answer rejects, so the
        // caller answers 503 and never forwards an old bearer on a guess
        let answer: Awaited<ReturnType<typeof provider.refresh>>;
        try {
          answer = await provider.refresh(entry.session.sessionToken);
        } catch {
          return { kind: 'unavailable', entry };
        }
        if (answer.kind === 'ended') {
          // as below: an answer about a session the authenticator step has replaced ends nothing
          const held = await store.get(key);
          if (held?.kind === 'session' && held.revision !== entry.revision) {
            return { kind: 'live', entry: held };
          }
          endStreams(key);
          await store.delete(key);
          return { kind: 'ended' };
        }
        if (answer.kind === 'failed') return { kind: 'unavailable', entry };
        // the entry changed while the provider answered (the authenticator step stored a session
        // holding the factor): keep it, never overwrite it with the older answer (re-review F3)
        const current = await store.get(key);
        if (current === undefined) return { kind: 'ended' };
        if (current.revision !== entry.revision) {
          return current.kind === 'session' ? { kind: 'live', entry: current } : { kind: 'ended' };
        }
        const next: SessionEntry = {
          kind: 'session',
          session: answer.session,
          bearerAt: now(),
          endsAt: Math.min(entry.endsAt, endOf(answer.session)),
        };
        return (await store.update(key, next)) ? { kind: 'live', entry: next } : { kind: 'ended' };
      })
      .finally(() => {
        if (renewing.get(id) === task) renewing.delete(id);
      });
    renewing.set(id, task);
    return task;
  }

  async function end(key: string, entry: StoreEntry | undefined): Promise<boolean> {
    endStreams(key);
    let failure: unknown;
    try {
      await store.delete(key);
    } catch (error) {
      // the provider is still told to end the session; the request then fails closed (503)
      failure = error;
    }
    let revoked = true;
    if (entry?.kind === 'session') {
      try {
        revoked = await provider.revoke(entry.session.sessionToken);
      } catch {
        revoked = false;
      }
    }
    if (failure !== undefined)
      throw failure instanceof Error ? failure : new Error('session store failed');
    return revoked;
  }

  async function state(request: Request): Promise<Response> {
    let found: Awaited<ReturnType<typeof entryOf>>;
    try {
      found = await entryOf(request);
    } catch {
      return json(503, { state: 'unavailable' });
    }
    if (found === undefined) return json(200, { state: 'signed_out' });
    if (found.entry?.kind !== 'session') {
      // a pending sign-in keeps its cookie; a key the store does not hold is removed
      return json(200, { state: 'signed_out' }, found.entry === undefined ? cleared() : undefined);
    }
    let renewal: Renewal;
    try {
      renewal = await renew(found.key, found.entry, true);
    } catch {
      return json(503, { state: 'unavailable' });
    }
    if (renewal.kind === 'ended') return json(200, { state: 'signed_out' }, cleared());
    // the provider could not answer: say so and keep the session (the person is not let in)
    if (renewal.kind === 'unavailable') return json(503, { state: 'unavailable' });
    return json(
      200,
      { state: 'signed_in', person: personOf(renewal.entry.session.subject) },
      sessionCookie(cookieName, found.key, secondsLeft(renewal.entry.endsAt)),
    );
  }

  async function sendCode(request: Request, body: string): Promise<Response> {
    const input = closedBody(body, ['email']);
    if (input === undefined) return apiError(400, 'API_BODY_INVALID_JSON', false);
    const email = input.email ?? '';
    const previous = await entryOf(request);
    if (previous !== undefined) await end(previous.key, previous.entry);
    if (email.length > MAX_EMAIL_LENGTH || !EMAIL.test(email)) {
      return json(200, failed('invalid'), previous === undefined ? undefined : cleared());
    }
    const sent = await provider.sendEmailCode(email);
    if (sent.kind === 'failed') {
      return json(200, failed(sent.reason), previous === undefined ? undefined : cleared());
    }
    const endsAt = now() + PENDING_SIGN_IN_MS;
    const key = await store.create({
      kind: 'pending',
      ...(sent.attempt === undefined ? {} : { attempt: sent.attempt }),
      endsAt,
    });
    if (key === undefined) return json(200, failed('unavailable'), cleared());
    return json(200, { outcome: 'code_sent' }, sessionCookie(cookieName, key, secondsLeft(endsAt)));
  }

  async function confirmCode(request: Request, body: string): Promise<Response> {
    const input = closedBody(body, ['code']);
    if (input === undefined) return apiError(400, 'API_BODY_INVALID_JSON', false);
    const found = await entryOf(request);
    if (found?.entry?.kind !== 'pending') return json(200, failed('expired'), cleared());
    const code = input.code ?? '';
    if (!CODE.test(code)) return json(200, failed('invalid'));
    const attempt: BearerCredential | undefined = found.entry.attempt;
    // an unknown address: the same answer as a wrong code, and the provider is not asked
    if (attempt === undefined) return json(200, failed('invalid'));
    const answer = await provider.confirmEmailCode(attempt, code);
    if (answer.kind === 'failed') {
      if (answer.reason === 'expired') {
        await store.delete(found.key);
        return json(200, failed('expired'), cleared());
      }
      return json(200, failed(answer.reason));
    }
    await store.delete(found.key);
    const endsAt = endOf(answer.session);
    if (endsAt <= now()) {
      await provider.revoke(answer.session.sessionToken).catch(() => false);
      return json(200, failed('expired'), cleared());
    }
    // a new key at sign-in: a value seen before it is worthless after it (D5)
    let key: string | undefined;
    try {
      key = await store.create({
        kind: 'session',
        session: answer.session,
        bearerAt: now(),
        endsAt,
      });
    } catch (error) {
      // the store could not take it: the provider's new session is ended, never left alive unseen
      await provider.revoke(answer.session.sessionToken).catch(() => false);
      throw error;
    }
    if (key === undefined) {
      await provider.revoke(answer.session.sessionToken).catch(() => false);
      return json(200, failed('unavailable'), cleared());
    }
    return json(200, { outcome: 'signed_in' }, sessionCookie(cookieName, key, secondsLeft(endsAt)));
  }

  async function liveSession(
    request: Request,
  ): Promise<{ key: string; entry: SessionEntry } | undefined> {
    const found = await entryOf(request);
    return found?.entry?.kind === 'session' ? { key: found.key, entry: found.entry } : undefined;
  }

  async function secondFactorStatus(request: Request): Promise<Response> {
    const live = await liveSession(request);
    if (live === undefined) return json(200, { status: 'unknown' });
    try {
      return json(200, { status: await provider.secondFactorStatus(live.entry.session.subject) });
    } catch {
      return json(200, { status: 'unknown' });
    }
  }

  async function startEnrolment(request: Request, body: string): Promise<Response> {
    if (closedBody(body, []) === undefined) return apiError(400, 'API_BODY_INVALID_JSON', false);
    const live = await liveSession(request);
    if (live === undefined) return json(200, failed('expired'));
    const answer = await provider.startEnrolment(live.entry.session.subject);
    if (answer.kind === 'failed') return json(200, failed(answer.reason));
    const { secret, qrImage, recoveryCodes } = answer.enrolment;
    return json(200, {
      outcome: 'started',
      enrolment: {
        secret,
        ...(qrImage === undefined ? {} : { qr_image: qrImage }),
        recovery_codes: recoveryCodes,
      },
    });
  }

  async function totp(request: Request, body: string): Promise<Response> {
    const input = closedBody(body, ['code']);
    if (input === undefined) return apiError(400, 'API_BODY_INVALID_JSON', false);
    const live = await liveSession(request);
    if (live === undefined) return json(200, failed('expired'));
    const code = input.code ?? '';
    if (!CODE.test(code)) return json(200, failed('invalid'));
    const { session } = live.entry;
    const answer = await provider.authenticateTotp(session.subject, session.sessionToken, code);
    if (answer.kind === 'failed') return json(200, failed(answer.reason));
    // one sign-in holds one session: when the provider answers the step with another one, the one that
    // is not kept is ended there. The provider adapter logs a failure; it does not stop the sign-in.
    const replaced =
      session.id !== undefined &&
      answer.session.id !== undefined &&
      session.id !== answer.session.id;
    const endAtProvider = async (left: ProviderSession): Promise<void> => {
      if (replaced) await provider.revoke(left.sessionToken).catch(() => false);
    };
    // whatever session holds the factor, the start and so the end of the sign-in do not move
    const next: SessionEntry = {
      kind: 'session',
      session: answer.session,
      bearerAt: now(),
      endsAt: Math.min(live.entry.endsAt, endOf(answer.session)),
    };
    let kept: boolean;
    try {
      kept = await store.update(live.key, next);
    } catch (error) {
      await endAtProvider(answer.session);
      throw error;
    }
    if (!kept) {
      await endAtProvider(answer.session);
      return json(200, failed('expired'), cleared());
    }
    await endAtProvider(session);
    return json(200, { outcome: 'verified' });
  }

  async function signOut(request: Request): Promise<Response> {
    const found = await entryOf(request);
    const revoked = found === undefined ? true : await end(found.key, found.entry);
    return json(200, { outcome: 'signed_out', revoked }, cleared());
  }

  interface Route {
    readonly method: 'GET' | 'POST';
    readonly run: (request: Request, body: string) => Promise<Response>;
  }
  const routes: Readonly<Record<string, Route>> = Object.freeze({
    '': { method: 'GET', run: state },
    '/email-code': { method: 'POST', run: sendCode },
    '/email-code/confirm': { method: 'POST', run: confirmCode },
    '/second-factor': { method: 'GET', run: secondFactorStatus },
    '/second-factor/enrolment': { method: 'POST', run: startEnrolment },
    '/second-factor/enrolment/confirm': { method: 'POST', run: totp },
    '/second-factor/challenge': { method: 'POST', run: totp },
    '/sign-out': { method: 'POST', run: signOut },
  });

  async function session(request: Request): Promise<Response> {
    try {
      const path = new URL(request.url).pathname;
      if (path !== SESSION_PATH && !path.startsWith(`${SESSION_PATH}/`)) {
        return apiError(404, 'API_ROUTE_NOT_FOUND', false);
      }
      const route = Object.hasOwn(routes, path.slice(SESSION_PATH.length))
        ? routes[path.slice(SESSION_PATH.length)]
        : undefined;
      if (route === undefined) return apiError(404, 'API_ROUTE_NOT_FOUND', false);
      if (request.method.toUpperCase() !== route.method) {
        return apiError(400, 'API_METHOD_NOT_ALLOWED', false);
      }
      if (route.method === 'GET') return await route.run(request, '');
      if (!sameOriginRequest(request, origin)) {
        return apiError(403, 'API_CORS_ORIGIN_NOT_ALLOWED', false);
      }
      if (!isJsonContent(request)) return apiError(400, 'API_UNSUPPORTED_MEDIA_TYPE', false);
      const body = await readBody(request, MAX_SESSION_BODY_BYTES);
      if (body === undefined) return apiError(400, 'API_BODY_TOO_LARGE', false);
      return await route.run(request, body);
    } catch {
      return json(503, { outcome: 'failed', reason: 'unavailable' });
    }
  }

  /**
   * FIX-OPSW-014 D-11: the API's open stream, passed through as it arrives. Only an answer that says
   * it is an event stream is passed; anything else under a 200 is refused as unavailable. The
   * upstream call ends when the browser leaves or the session the stream was opened under ends.
   */
  async function passStream(
    request: Request,
    upstream: Response,
    controller: AbortController,
    key: string | undefined,
    setCookie: string | undefined,
  ): Promise<Response> {
    const source = upstream.body;
    if (source === null || !EVENT_STREAM.test(upstream.headers.get('content-type') ?? '')) {
      controller.abort();
      return apiError(503, 'API_NOT_READY', true, setCookie);
    }
    // the browser left while the API answered: nothing to pass, nothing to remember
    if (request.signal.aborted) {
      controller.abort();
      return apiError(503, 'API_NOT_READY', true, setCookie);
    }
    // the session ended while the API answered (a sign-out, the age refusal of another call): its
    // streams were ended then, and this one must not start under a key nothing will end
    const entry = key === undefined ? undefined : await store.get(key);
    if (key !== undefined && entry?.kind !== 'session') {
      controller.abort();
      return apiError(503, 'API_NOT_READY', true, cleared());
    }
    const id = key === undefined ? undefined : storeDigest(key);
    if (id !== undefined) {
      const open = streams.get(id) ?? new Set<AbortController>();
      if (open.size >= MAX_STREAMS_PER_SESSION) {
        controller.abort();
        return apiError(503, 'API_STREAM_CAPACITY', true, setCookie);
      }
      streams.set(id, open);
      open.add(controller);
    }
    // the store drops a session at its end without a call here, so the stream ends itself then
    const atSessionEnd =
      entry?.kind === 'session'
        ? setTimeout(
            () => {
              controller.abort();
            },
            Math.max(0, entry.endsAt - now()),
          )
        : undefined;
    if (typeof atSessionEnd === 'object') atSessionEnd.unref();
    const forget = (): void => {
      clearTimeout(atSessionEnd);
      request.signal.removeEventListener('abort', leave);
      if (id === undefined) return;
      const open = streams.get(id);
      open?.delete(controller);
      if (open?.size === 0) streams.delete(id);
    };
    const leave = (): void => {
      forget();
      controller.abort();
    };
    request.signal.addEventListener('abort', leave, { once: true });
    const reader: ReadableStreamDefaultReader<Uint8Array> = source.getReader();
    const passed = new ReadableStream<Uint8Array>({
      async pull(sink) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            forget();
            sink.close();
            return;
          }
          sink.enqueue(value);
        } catch {
          // the upstream call was ended (the browser left, the session ended) or failed: the
          // stream closes, and the screen opens another when it may
          forget();
          sink.close();
        }
      },
      cancel() {
        forget();
        controller.abort();
      },
    });
    const out = baseHeaders();
    out.set('content-type', EVENT_STREAM_CONTENT_TYPE);
    // as the API says it: a proxy in front of this application must not hold the events back
    out.set('x-accel-buffering', 'no');
    for (const name of ['x-request-id', 'x-correlation-id']) {
      const value = upstream.headers.get(name);
      if (value !== null) out.set(name, value);
    }
    if (setCookie !== undefined) out.append('set-cookie', setCookie);
    return new Response(passed, { status: 200, headers: out });
  }

  async function forward(request: Request): Promise<Response> {
    try {
      const url = new URL(request.url);
      const method = request.method.toUpperCase();
      const operation = operations.find((candidate) => candidate.matches(method, url.pathname));
      if (operation === undefined) return apiError(404, 'API_ROUTE_NOT_FOUND', false);
      if (!sameOriginRequest(request, origin)) {
        return apiError(403, 'API_CORS_ORIGIN_NOT_ALLOWED', false);
      }
      // FIX-OPSW-014 D-11: a stream is a GET that holds a connection of the API for its lifetime, so
      // a page of another origin may not open one with the person's cookie (a browser says where a
      // request comes from; a caller that is not a browser carries nobody's cookie)
      if (operation.stream) {
        const site = request.headers.get('sec-fetch-site');
        if (site !== null && site !== 'same-origin') {
          return apiError(403, 'API_CORS_ORIGIN_NOT_ALLOWED', false);
        }
      }
      let body: string | undefined;
      if (BODY_METHODS.has(method)) {
        body = await readBody(request, MAX_FORWARDED_BODY_BYTES);
        if (body === undefined) return apiError(400, 'API_BODY_TOO_LARGE', false);
      }
      const headers = new Headers();
      for (const name of FORWARDED_REQUEST_HEADERS) {
        const value = request.headers.get(name);
        if (value !== null) headers.set(name, value);
      }
      let setCookie: string | undefined;
      const found = await entryOf(request);
      let live: { key: string; entry: SessionEntry } | undefined;
      if (found?.entry?.kind === 'session') {
        const renewal = await renew(found.key, found.entry, false);
        // the provider could not renew: the old bearer goes, and the API answers for it
        if (renewal.kind === 'ended') setCookie = cleared();
        else live = { key: found.key, entry: renewal.entry };
      }
      if (live !== undefined)
        headers.set('authorization', `Bearer ${live.entry.session.bearer.reveal()}`);
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
      }, UPSTREAM_TIMEOUT_MS);
      let upstream: Response;
      let text: string;
      try {
        upstream = await http(`${apiOrigin}${url.pathname}${url.search}`, {
          method,
          headers,
          ...(body === undefined || body === '' ? {} : { body }),
          redirect: 'manual',
          signal: controller.signal,
        });
        if (operation.stream && upstream.status === 200) {
          // the deadline covered the wait for the answer; an open stream has none here (the API
          // ends it at its lifetime)
          clearTimeout(timer);
          return await passStream(request, upstream, controller, live?.key, setCookie);
        }
        const read = await readBody(upstream, MAX_UPSTREAM_BODY_BYTES);
        if (read === undefined) return apiError(503, 'API_NOT_READY', true, setCookie);
        text = read;
      } catch {
        return apiError(
          503,
          controller.signal.aborted ? 'API_REQUEST_TIMEOUT' : 'API_NOT_READY',
          true,
          setCookie,
        );
      } finally {
        clearTimeout(timer);
      }
      if (upstream.status >= 300 && upstream.status < 400) {
        return apiError(503, 'API_NOT_READY', true, setCookie);
      }
      // FIX-OPSW-014 D-11: an API that has no such stream (its routes are mounted only where its
      // stream settings are set) is not an error of this application: the browser is told "no
      // stream" without a failed request in its console. Only the API's own route-not-found.
      if (
        operation.stream &&
        upstream.status === 404 &&
        errorCodeOf(text) === 'API_ROUTE_NOT_FOUND'
      ) {
        const none = baseHeaders();
        if (setCookie !== undefined) none.append('set-cookie', setCookie);
        return new Response(null, { status: 204, headers: none });
      }
      // D14: the API's refusal for the staff session's age ends the session here too
      if (
        upstream.status === 401 &&
        live !== undefined &&
        errorCodeOf(text) === 'AUTH_SESSION_TOO_OLD'
      ) {
        await end(live.key, live.entry);
        setCookie = cleared();
      }
      const out = baseHeaders();
      for (const name of RETURNED_RESPONSE_HEADERS) {
        const value = upstream.headers.get(name);
        if (value !== null) out.set(name, value);
      }
      if (setCookie !== undefined) out.append('set-cookie', setCookie);
      const empty = upstream.status === 204 || upstream.status === 304;
      return new Response(empty ? null : text, { status: upstream.status, headers: out });
    } catch {
      return apiError(503, 'API_NOT_READY', true);
    }
  }

  return Object.freeze({ session, forward });
}

function errorCodeOf(text: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const error = (parsed as { error?: unknown }).error;
    if (typeof error !== 'object' || error === null) return undefined;
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  } catch {
    return undefined;
  }
}
