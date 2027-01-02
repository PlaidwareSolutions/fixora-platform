import type { IncomingMessage, ServerResponse } from 'node:http';

import {
  ANONYMOUS,
  type AuthIdentity,
  type AuthenticationProvider,
  type Authorizer,
  type Principal,
  AUTH_REQUIRED,
  authorize,
  enforceStaffGrantStrength,
  SESSION_AGE_RULES,
  requireMultiFactor,
  requireRecentAuthentication,
  requireSessionWithin,
} from '@fixora/platform-auth';
import { AFTER_OUTSIDE, type Database, readExpectedVersion } from '@fixora/platform-database';
import { AppError, type ErrorDefinition, toAppError } from '@fixora/platform-errors';
import {
  IDEMPOTENCY_KEY_HEADER,
  type IdempotentResult,
  MAX_LEASE_MS,
  requestFingerprint,
  receiveOnce,
  requireIdempotencyKey,
  runExclusive,
  runIdempotent,
} from '@fixora/platform-idempotency';
import {
  CORRELATION_HEADERS,
  type Logger,
  NOOP_TELEMETRY,
  type RequestContext,
  type Telemetry,
  describeError,
  extendContext,
  runWithContext,
} from '@fixora/platform-observability';
import { readStreamResource } from '@fixora/platform-realtime';
import {
  RATE_LIMITED,
  RATE_LIMIT_UNAVAILABLE,
  type RateLimitDecision,
  type RateLimiter,
} from '@fixora/platform-security';
import { bodyFingerprint, verifyDelivery } from '@fixora/platform-webhooks';
import { type JsonValue, isRecord } from '@fixora/shared-types';

import { type ActorResolver, type ResolvedActor, readResolvedActor } from './actor.js';
import { authenticateRequest } from './authentication.js';
import { ClientDisconnected, readJsonBody, readRawBody } from './body.js';
import { readClientHeaders } from './client-headers.js';
import {
  type CorsPolicy,
  NO_CORS_ORIGINS,
  PREFLIGHT_VARY,
  type PreflightRefusal,
  actualCorsHeaders,
  corsApplies,
  evaluatePreflight,
  isPreflight,
} from './cors.js';
import {
  API_ACTOR_NOT_REGISTERED,
  API_CORS_ORIGIN_NOT_ALLOWED,
  API_CORS_PREFLIGHT_REFUSED,
  API_METHOD_NOT_ALLOWED,
  API_REQUEST_TIMEOUT,
  API_ROUTE_NOT_FOUND,
  API_STREAM_CAPACITY,
} from './errors.js';
import { type HeaderGetter, headerGetter } from './headers.js';
import { type EstablishedRequestContext, establishRequestContext } from './identifiers.js';
import { EXCLUSIVE_LEASE_DEADLINES } from './lease.js';
import {
  type CorsLogOutcome,
  type RateLimitLogOutcome,
  type WebhookLogOutcome,
  logRequest,
} from './request-log.js';
import {
  HTTP_SERVER_DENIED,
  HTTP_SERVER_DURATION,
  HTTP_SERVER_REQUESTS,
  requestLabels,
} from './telemetry.js';
import { writeFailure, writeSuccess } from './respond.js';
import { retryOnSerializationFailure } from './serialization-retry.js';
import type { ApiRequest, ApiResponse, RouteDefinition, Router } from './router.js';
import {
  type StreamEndReason,
  StreamRegistry,
  type StreamSettings,
  runStatusStream,
} from './stream.js';

export interface PipelineSettings {
  readonly bodyLimitBytes: number;
  readonly requestTimeoutMs: number;
  /** The status-stream settings (FIX-API-006); required when the router has a stream route. */
  readonly stream?: StreamSettings;
  /**
   * The cross-origin policy of `/api/v1` (FIX-SEC-002, decisions D8 and D9) from
   * `API_CORS_ALLOWED_ORIGINS`, which the bootstrap always passes. Absent, no origin is allowed: a
   * preflight is refused and no response carries `Access-Control-Allow-Origin`.
   */
  readonly cors?: CorsPolicy;
}

export interface PipelineDependencies {
  readonly router: Router;
  readonly logger: Logger;
  /** The one authentication provider the bootstrap composed. */
  readonly provider: AuthenticationProvider;
  /**
   * The one authoriser the bootstrap composed: the pipeline authorises every route's `access`
   * declaration with it (ADR-0011 S5) and hands it to every handler.
   */
  readonly authorizer: Authorizer;
  /**
   * Resolves the internal actor of every `authenticated` request (FIX-ID-002 D4); required when the
   * router has an authenticated route. The bootstrap composes it from the Customer & Identity
   * facade; a suite without that domain uses the stub of `actor.test-support.ts`.
   */
  readonly actorResolver?: ActorResolver;
  readonly settings: PipelineSettings;
  /**
   * The database an idempotent route's (FIX-API-003) or a webhook route's (FIX-API-005) transaction is
   * opened on; required when the router has either.
   */
  readonly database?: Database;
  /** Produces request and correlation identifiers; `randomUUID` by default. Injected for deterministic tests. */
  readonly generateId?: () => string;
  /** A monotonic clock in milliseconds; `performance.now` by default. Injected for deterministic tests. */
  readonly now?: () => number;
  /**
   * The telemetry the request instruments, the request span and unexpected-failure reports go to
   * (FIX-OBS-002); none when absent.
   */
  readonly telemetry?: Telemetry;
  /**
   * The rate limiter of `@fixora/platform-security` (FIX-SEC-002, decision D12); required when a
   * route binds a bucket, and it must hold a rule for every bound bucket. The bootstrap composes none
   * yet: no route binds a bucket.
   */
  readonly rateLimiter?: RateLimiter;
  /** ADR-0014 decision 4: the email-verification step of an authenticated request; none when absent. */
  readonly accountVerifier?: AccountVerifier;
  /** The wall clock the recent-sign-in check reads; the system clock by default. Injected for tests. */
  readonly wallClock?: () => Date;
}

/**
 * ADR-0014 decision 4: verifies a `PENDING_VERIFICATION` account whose provider reported the email
 * address verified. The composition implements it with the Customer & Identity `VerifyUser`
 * command run as the registered system actor `identity.email-verification`; it returns the actor as
 * it stands afterwards. Idempotent: an account that is not pending is returned untouched.
 */
export interface AccountVerifier {
  verify(input: {
    readonly identity: AuthIdentity;
    readonly actor: ResolvedActor;
    readonly signal: AbortSignal;
  }): Promise<ResolvedActor>;
}

export interface RequestListener {
  (request: IncomingMessage, response: ServerResponse): void;
  /** Ends every open status stream (FIX-API-006 D6), so a shutdown converges without waiting for them. */
  closeStreams(): void;
  /**
   * FIX-COM-006 final check m5: waits, at most `graceMs`, for the webhook after-commit steps still
   * running, so a graceful shutdown does not close the database under them. What the bound cuts off
   * is redone by the owner's sweep (ADR-0019 PC-7).
   */
  drainAfterCommit(graceMs: number): Promise<void>;
}

/**
 * The request target as sent, parsed only when it is the origin form (`/path?query`, RFC 9112
 * section 3.2.1) or the absolute form with an http(s) scheme as a proxy sends it; a scheme-relative
 * `//host/path`, a backslash or anything else is `null` and matches no route, because WHATWG URL
 * resolution would otherwise rewrite it into a path the client did not send.
 */
export function parseRequestTarget(raw: string | undefined): URL | null {
  if (raw === undefined || raw.includes('\\')) return null;
  try {
    if (raw.startsWith('/') && !raw.startsWith('//')) return new URL(raw, 'http://fixora.invalid');
    if (/^https?:\/\//i.test(raw)) return new URL(raw);
  } catch {
    return null;
  }
  return null;
}

/** The abort reason as an error: the pipeline aborts with `API_REQUEST_TIMEOUT`; anything else is normalised. */
function deadlineReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new AppError(API_REQUEST_TIMEOUT);
}

/** How long the answer of a refused request waits for its `afterRefusal` step (G-COM-005-10). */
export const AFTER_REFUSAL_MS = 2_000;

/** Settles with `work`, or rejects after `ms`; what becomes of `work` then is nobody's concern any more. */
async function within(ms: number, work: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error('the step took too long and is no longer waited for'));
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Settles with `work`, or rejects with the deadline's reason once `signal` aborts; a late outcome of
 * `work` is then discarded (its rejection handled), so a slow handler can neither answer twice nor
 * surface as an unhandled rejection. A rejection that is not an error is normalised with the
 * non-throwing `toAppError`, so this path can never throw and leave the request unsettled.
 */
export function underDeadline<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const discard = (): void => {
    work.catch(() => undefined);
  };
  if (signal.aborted) {
    discard();
    return Promise.reject(deadlineReason(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      discard();
      reject(deadlineReason(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : toAppError(error));
      },
    );
  });
}

/** A handler's response as the idempotency record stores it, exactly, so a replay writes the same envelope. */
function asStored(response: ApiResponse): IdempotentResult {
  if (response.status === 204) return { status: 204 };
  const data: unknown = response.data;
  return data === undefined
    ? { status: response.status ?? 200 }
    : { status: response.status ?? 200, data: response.data };
}

/** The one-time fields a handler returned beside its stored data (FIX-ID-007), if any. */
function onceOf(response: ApiResponse): Readonly<Record<string, JsonValue>> | undefined {
  return 'once' in response ? response.once : undefined;
}

/**
 * The first answer of an idempotent route: the stored data with the one-time fields merged in. The
 * merge applies to an object `data` only (a one-time field beside an array or a scalar is a
 * programming error and is refused, never dropped); nothing merged here is ever stored.
 */
function withOnce(
  stored: ApiResponse,
  once: Readonly<Record<string, JsonValue>> | undefined,
): ApiResponse {
  if (once === undefined) return stored;
  const data: unknown = 'data' in stored ? stored.data : undefined;
  if (stored.status === 204 || !isRecord(data) || Array.isArray(data)) {
    throw new Error('a one-time field was returned beside data that is not an object');
  }
  return {
    status: stored.status ?? 200,
    data: { ...(data as Readonly<Record<string, JsonValue>>), ...once },
  };
}

/** A stored result as the success writer takes it: the same status and data as the first answer. */
function asResponse(result: IdempotentResult): ApiResponse {
  if (result.status === 204) return { status: 204 };
  // `data` may be absent, exactly as it was in the first answer; the writer then omits it again.
  return { status: result.status as 200 | 201 | 202, data: result.data as JsonValue };
}

/**
 * `HEAD` is answered by the `GET` route of the same path (RFC 9110 section 9.3.2): the handler runs
 * and Node sends the headers without the body. Every other method is matched as sent; `OPTIONS` has
 * no route: a CORS preflight under `/api/v1` is answered before routing (FIX-SEC-002, decision D9),
 * and any other `OPTIONS` is a method the path does not accept.
 */
function routingMethod(method: string): string {
  return method === 'HEAD' ? 'GET' : method;
}

/** The cross-origin facts of one request, decided once before anything else (FIX-SEC-002, D9). */
interface RequestCors {
  /** An `/api/v1` preflight: answered before routing and authentication. */
  readonly preflight: boolean;
  /** The headers every answer of this request carries; none outside `/api/v1`. */
  readonly headers: Readonly<Record<string, string>>;
  /** `applied` when an actual request's allowed origin was echoed. */
  readonly outcome: 'applied' | undefined;
}

const NO_REQUEST_CORS: RequestCors = Object.freeze({
  preflight: false,
  headers: Object.freeze({}),
  outcome: undefined,
});

function requestCors(
  policy: CorsPolicy,
  method: string,
  url: URL | null,
  header: HeaderGetter,
): RequestCors {
  if (url === null || !corsApplies(url.pathname)) return NO_REQUEST_CORS;
  // a preflight's refusal must not carry Access-Control-Allow-Origin; its success sets its own headers
  if (isPreflight(method, header)) {
    return { preflight: true, headers: { vary: PREFLIGHT_VARY }, outcome: undefined };
  }
  const headers = actualCorsHeaders(policy, header('origin'));
  return {
    preflight: false,
    headers,
    outcome: 'access-control-allow-origin' in headers ? 'applied' : undefined,
  };
}

/**
 * The methods a preflight may ask for on a path, from the router (decision D9): every method a route
 * declares there, with `HEAD` beside a `GET` that is not a stream; `null` when no route has the path.
 * No route declares `OPTIONS`, so matching it lists the path's methods without matching one.
 */
function preflightMethods(
  router: Router,
  pathname: string,
): { readonly methods: readonly string[]; readonly pattern: string } | null {
  const match = router.match('OPTIONS', pathname);
  if (match.kind !== 'method-not-allowed') return null;
  const methods: string[] = [];
  for (const allowed of match.allowed) {
    methods.push(allowed);
    if (allowed !== 'GET') continue;
    const get = router.match('GET', pathname);
    if (get.kind === 'matched' && get.route.stream === undefined) methods.push('HEAD');
  }
  return { methods, pattern: match.pattern };
}

function preflightRefusal(reason: PreflightRefusal): AppError {
  if (reason === 'origin') return new AppError(API_CORS_ORIGIN_NOT_ALLOWED);
  if (reason === 'not-found') return new AppError(API_ROUTE_NOT_FOUND);
  return new AppError(API_CORS_PREFLIGHT_REFUSED, { details: { reason } });
}

/**
 * The actor step (FIX-ID-002 D4): the resolver's answer under the deadline, read strictly. An
 * answer that is not an actor is the resolver's programming error and fails the request as an
 * unexpected failure; it never becomes `unregistered`.
 */
async function resolveActor(
  resolver: ActorResolver,
  principal: Principal,
  signal: AbortSignal,
): Promise<ResolvedActor> {
  if (principal.kind !== 'authenticated') {
    // requireAuthenticated makes this unreachable on an authenticated route; fail closed if it ever is not.
    throw new Error('an authenticated route was reached without an identity');
  }
  const actor = readResolvedActor(
    await underDeadline(resolver.resolve(principal.identity, signal), signal),
  );
  if (actor === undefined)
    throw new Error('the actor resolver returned a value that is not an actor');
  return actor;
}

/**
 * ADR-0014 decision 4: runs the verifier under the deadline. A verification that fails (a concurrent
 * request verified the same account first, a database fault) never fails the request: the account
 * stays as it was and the next request tries again; only the request's own deadline is rethrown.
 */
async function verifyAccount(
  verifier: AccountVerifier,
  identity: AuthIdentity,
  actor: ResolvedActor,
  signal: AbortSignal,
): Promise<ResolvedActor> {
  try {
    const next = readResolvedActor(
      await underDeadline(verifier.verify({ identity, actor, signal }), signal),
    );
    return next ?? actor;
  } catch (cause) {
    if (signal.aborted) throw cause;
    return actor;
  }
}

/** The limiter's own refusal to count, as it is; anything else that stopped the count, wrapped (D13). */
function rateLimitUnavailable(cause: unknown): AppError {
  return cause instanceof AppError && cause.code === RATE_LIMIT_UNAVAILABLE.code
    ? cause
    : new AppError(RATE_LIMIT_UNAVAILABLE, { cause });
}

/**
 * The request pipeline of FIX-API-001 (decision D3), composed once per process and run for every
 * request: identifiers and context, client headers, the cross-origin policy of `/api/v1` (a preflight
 * is answered here; FIX-SEC-002), routing, authentication, the rate limit of a bound route
 * (FIX-SEC-002), the internal actor of an authenticated route (FIX-ID-002 D4), the idempotency key,
 * the body (after the authorisation and the route's own check on a `beforeBody` route,
 * FIX-DIAG-013), the expected version, the route's resource and its authorisation under the deadline
 * (ADR-0011 S5), then the handler (in the request transaction on an idempotent route), the
 * envelope, one log line. Every failure is translated through `toErrorResponse`; the listener
 * itself never throws and never rejects.
 */
export function createRequestListener(deps: PipelineDependencies): RequestListener {
  // FIX-COM-006 final check m5: webhook after-commit steps still running, for the shutdown drain
  const afterCommitInFlight = new Set<Promise<void>>();
  const { router, logger, provider, settings } = deps;
  const { database, actorResolver, accountVerifier } = deps;
  const wallClock = deps.wallClock ?? ((): Date => new Date());
  // ADR-0014 note of 2026-11-09 (FIX-SEC-004 H-S1): the one authoriser every decision of a request goes
  // through (the route's own, a resource function's, a handler's, a stream's) refuses an allow made
  // through a staff grant unless the session shows the staff factors and age, whatever the route.
  const authorizer = enforceStaffGrantStrength(deps.authorizer, { now: wallClock });
  if (
    router.routes.some((route) => route.auth === 'authenticated') &&
    (actorResolver === undefined || typeof actorResolver.resolve !== 'function')
  ) {
    throw new TypeError(
      'createRequestListener: an authenticated route needs deps.actorResolver (FIX-ID-002 D4)',
    );
  }
  for (const { operationId, outsideCallTimeoutMs } of router.routes) {
    if (outsideCallTimeoutMs !== undefined && outsideCallTimeoutMs >= settings.requestTimeoutMs) {
      throw new TypeError(
        `createRequestListener: the outside call of ${operationId} must end inside the request deadline`,
      );
    }
  }
  if (
    database === undefined &&
    router.routes.some((route) => route.idempotency !== 'none' || route.auth === 'signature')
  ) {
    throw new TypeError(
      'createRequestListener: an idempotent or webhook route needs deps.database for its transaction',
    );
  }
  if (settings.stream === undefined && router.routes.some((route) => route.stream !== undefined)) {
    throw new TypeError(
      'createRequestListener: a stream route needs settings.stream (API_SSE_HEARTBEAT_MS, API_SSE_MAX_LIFETIME_MS, API_SSE_MAX_STREAMS)',
    );
  }
  const { rateLimiter } = deps;
  const rateLimited = router.routes.filter((route) => route.rateLimit !== undefined);
  if (rateLimited.length > 0) {
    if (
      rateLimiter === undefined ||
      !Array.isArray(rateLimiter.buckets) ||
      typeof rateLimiter.hit !== 'function'
    ) {
      throw new TypeError(
        'createRequestListener: a rate-limited route needs deps.rateLimiter (createRateLimiter of @fixora/platform-security)',
      );
    }
    for (const route of rateLimited) {
      if (!rateLimiter.buckets.includes(route.rateLimit?.bucket ?? '')) {
        throw new TypeError(
          `createRequestListener: route ${route.operationId} counts against a bucket the rate limiter has no rule for`,
        );
      }
    }
  }
  const corsPolicy = settings.cors ?? NO_CORS_ORIGINS;
  if (!(corsPolicy.origins instanceof Set)) {
    throw new TypeError('createRequestListener: settings.cors must come from parseCorsOrigins');
  }
  const streams = new StreamRegistry();
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  const requests = telemetry.counter(HTTP_SERVER_REQUESTS);
  const denials = telemetry.counter(HTTP_SERVER_DENIED);
  const durations = telemetry.histogram(HTTP_SERVER_DURATION);
  const now = deps.now ?? ((): number => performance.now());

  async function serve(
    request: IncomingMessage,
    response: ServerResponse,
    header: HeaderGetter,
    established: EstablishedRequestContext,
    url: URL | null,
    cors: RequestCors,
    startedAt: number,
  ): Promise<AppError | undefined> {
    const { context, replaced } = established;
    let disconnected = false;
    response.once('close', () => {
      if (!response.writableFinished) disconnected = true; // the client left before the response was delivered
    });
    const clientGone = (): boolean => disconnected; // set by the 'close' listener, at any await
    if (replaced.length > 0) {
      logger.debug('request identifiers replaced', {
        replaced: replaced.map((key) => CORRELATION_HEADERS[key]), // header names only, never the refused value
      });
    }
    const client = readClientHeaders(header);
    const method = request.method ?? '';
    const controller = new AbortController();
    const endsAt = performance.now() + settings.requestTimeoutMs;
    const deadline = setTimeout(() => {
      controller.abort(new AppError(API_REQUEST_TIMEOUT));
    }, settings.requestTimeoutMs);
    let route: RouteDefinition | undefined;
    let pattern: string | undefined;
    let principal: Principal | undefined;
    let actor: ResolvedActor | undefined;
    // every path below assigns it; 0 only if one ever does not (logged as a disconnect)
    let status = 0;
    let failure: AppError | undefined;
    let idempotency: 'applied' | 'replayed' | undefined;
    let webhookOutcome: WebhookLogOutcome | undefined;
    let streamOutcome: StreamEndReason | undefined;
    let corsOutcome: CorsLogOutcome | undefined = cors.outcome;
    let rateLimitOutcome: RateLimitLogOutcome | undefined;
    let retryAfter: Readonly<Record<string, string>> = {};
    try {
      if (cors.preflight) {
        // Answered before authentication: a browser sends a preflight without credentials, and the
        // answer only says what the actual request may carry, which is then authenticated as any
        // other (D7, D9). A refusal carries no Access-Control-Allow-Origin.
        const methods = url === null ? null : preflightMethods(router, url.pathname);
        pattern = methods?.pattern;
        const decision = evaluatePreflight(corsPolicy, header, methods?.methods ?? null);
        if (decision.kind === 'refused') {
          corsOutcome = `preflight-refused:${decision.reason}`;
          throw preflightRefusal(decision.reason);
        }
        corsOutcome = 'preflight-allowed';
        status = writeSuccess(response, context, { status: 204 }, decision.headers);
      } else {
        const match =
          url === null
            ? { kind: 'not-found' as const }
            : router.match(routingMethod(method), url.pathname);
        if (match.kind === 'not-found') throw new AppError(API_ROUTE_NOT_FOUND);
        if (match.kind === 'method-not-allowed') {
          pattern = match.pattern;
          throw new AppError(API_METHOD_NOT_ALLOWED, { details: { allowed: [...match.allowed] } });
        }
        const matched = match.route;
        route = matched;
        if (matched.stream !== undefined && method === 'HEAD') {
          // a stream is opened by GET only; a HEAD would authorise and then hold nothing open (D2)
          throw new AppError(API_METHOD_NOT_ALLOWED, { details: { allowed: ['GET'] } });
        }
        // A webhook is authenticated by its signature below: a provider's Authorization header is not a
        // Fixora credential, so no bearer authentication runs and the principal stays anonymous (D3).
        const verified =
          matched.auth === 'signature'
            ? ANONYMOUS
            : await underDeadline(
                authenticateRequest(header('authorization'), matched.auth, provider),
                controller.signal,
              );
        principal = verified;
        const bucket = matched.rateLimit?.bucket;
        if (bucket !== undefined) {
          if (rateLimiter === undefined || verified.kind !== 'authenticated') {
            // defineRoute and createRequestListener make this unreachable; fail closed if it ever is not.
            throw new Error('a rate-limited route was reached without its limiter or identity');
          }
          // Counted after authentication and before the key and the body, under the deadline: a
          // limited request reads and runs nothing. A count that failed refuses the request with
          // RATE_LIMIT_UNAVAILABLE, one that outlived the deadline with the timeout; there is no
          // fail-open switch (FIX-SEC-002, D12 and D13).
          let decision: RateLimitDecision;
          try {
            decision = await underDeadline(
              rateLimiter.hit(bucket, verified.identity),
              controller.signal,
            );
          } catch (cause) {
            if (cause instanceof TypeError) throw cause; // a composition error, not an outage
            // the deadline keeps its own answer: the time may have gone to authentication
            if (cause instanceof AppError && cause.code === API_REQUEST_TIMEOUT.code) throw cause;
            rateLimitOutcome = 'unavailable';
            throw rateLimitUnavailable(cause);
          }
          if (decision.outcome === 'limited') {
            rateLimitOutcome = 'limited';
            retryAfter = { 'retry-after': String(decision.retryAfterSeconds) };
            throw new AppError(RATE_LIMITED);
          }
        }
        // ADR-0014 decisions 2 and 3 and its amendment of 2026-11-07: a route that declares a session
        // age, factor strength or recency refuses a session that does not show it, before the actor
        // is read and before authorisation; the client's claim is never consulted, only what the
        // provider reported. Age first: a second factor added to a session that is too old does not
        // cure it, so the person is sent to sign in again before being asked for a factor (FIX-SEC-004 D5)
        const access = matched.access;
        if (access !== undefined && verified.kind === 'authenticated') {
          if (access.sessionAge !== undefined) {
            requireSessionWithin(verified, {
              now: wallClock(),
              maxAgeMs: SESSION_AGE_RULES[access.sessionAge],
            });
          }
          if (access.requiredFactors !== undefined) requireMultiFactor(verified);
          if (access.recentAuthentication) {
            requireRecentAuthentication(verified, { now: wallClock() });
          }
        }
        // FIX-ID-002 D4: after the rate limit (a limited request reads nothing, FIX-SEC-002) and
        // before the key and the body. A principal no user maps is refused unless the route lets it
        // through (registration, GET /me); a lookup that failed refuses the request, never anonymous.
        let resolved: ResolvedActor | undefined;
        if (matched.auth === 'authenticated') {
          if (actorResolver === undefined) {
            // createRequestListener makes this unreachable; fail closed if it ever is not.
            throw new Error('an authenticated route was reached without its actor resolver');
          }
          resolved = await resolveActor(actorResolver, verified, controller.signal);
          // ADR-0014 decision 4: the provider's verdict is the only source of "email verified"
          if (
            accountVerifier !== undefined &&
            resolved.kind === 'user' &&
            resolved.status === 'PENDING_VERIFICATION' &&
            verified.kind === 'authenticated' &&
            verified.authentication?.emailVerified === true
          ) {
            resolved = await verifyAccount(
              accountVerifier,
              verified.identity,
              resolved,
              controller.signal,
            );
          }
          actor = resolved;
          if (resolved.kind === 'unregistered' && matched.access?.allowUnregistered !== true) {
            throw new AppError(API_ACTOR_NOT_REGISTERED);
          }
        }
        // the rest of the request, its handler and every log line it writes carry actor_id
        const requestContext: RequestContext =
          resolved?.kind === 'user'
            ? Object.freeze({ ...context, actor_id: resolved.id })
            : context;
        const proceed = (): Promise<void> =>
          runRoute(matched, match.params, verified, resolved, requestContext);
        if (resolved?.kind === 'user') await extendContext({ actor_id: resolved.id }, proceed);
        else await proceed();
      }
    } catch (thrown) {
      if (thrown instanceof ClientDisconnected) {
        disconnected = true;
        status = 0; // nothing can be written to a client that has gone
      } else {
        const translated = writeFailure(response, context, thrown, {
          ...cors.headers,
          ...retryAfter,
        });
        status = translated.status;
        failure = translated.error;
      }
    } finally {
      clearTimeout(deadline);
    }
    logRequest(logger, {
      method,
      route,
      pattern,
      pathShape: url === null ? router.shape('') : router.shape(url.pathname),
      status,
      durationMs: Math.max(0, Math.round(now() - startedAt)),
      principal,
      actor,
      client,
      error: failure,
      clientDisconnected: disconnected && streamOutcome === undefined, // a stream's own end is its reason
      stream: streamOutcome,
      idempotency,
      webhook: webhookOutcome,
      cors: corsOutcome,
      rateLimit: rateLimitOutcome,
    });
    // FIX-OBS-002: the request instruments and, for an unexpected server failure, an error report;
    // telemetry never fails the request it observes
    try {
      const labels = requestLabels(route?.operationId, method, status);
      requests.add(1, labels);
      if ((status === 401 || status === 403) && failure !== undefined) {
        denials.add(1, { operation: labels.operation, error_code: failure.code });
      }
      // a stream's duration is its lifetime, not a latency: it is counted, not timed
      if (streamOutcome === undefined) {
        durations.record(Math.max(0, now() - startedAt), {
          operation: labels.operation,
          status_class: labels.status_class,
        });
      }
      if (failure !== undefined && status >= 500 && !failure.retryable) {
        telemetry.reportError(failure, { operation: 'api.request' });
      }
    } catch {
      // a telemetry fault is the telemetry's; the response and its log line are already done
    }
    return status >= 500 ? failure : undefined;

    function readBodyOf(route: RouteDefinition): Promise<unknown> {
      return underDeadline(
        readJsonBody(request, route.bodyLimitBytes ?? settings.bodyLimitBytes, controller.signal),
        controller.signal,
      );
    }

    /**
     * From the idempotency key to the written response, inside the actor's context. Assigns the
     * outcome variables of `serve`; a failure rejects to its catch.
     */
    async function runRoute(
      route: RouteDefinition,
      params: Readonly<Record<string, string>>,
      principal: Principal,
      actor: ResolvedActor | undefined,
      requestContext: RequestContext,
    ): Promise<void> {
      const key =
        route.idempotency === 'none'
          ? undefined
          : requireIdempotencyKey(header(IDEMPOTENCY_KEY_HEADER));
      // FIX-DIAG-013: a route with `beforeBody` is authorised and checked first; its body is read below
      const early = route.beforeBody;
      const body: unknown =
        route.body === 'json' && early === undefined ? await readBodyOf(route) : undefined;
      const rawBody =
        route.body === 'raw'
          ? await underDeadline(
              readRawBody(request, settings.bodyLimitBytes, controller.signal),
              controller.signal,
            )
          : undefined;
      const expectedVersion =
        route.concurrency === 'expected-version'
          ? readExpectedVersion(
              typeof body === 'object' && body !== null && !Array.isArray(body)
                ? (body as Record<string, unknown>).expected_version
                : undefined,
            )
          : undefined;
      const apiRequest: ApiRequest = Object.freeze({
        method: route.method,
        path: url?.pathname ?? '/',
        params,
        query: url?.searchParams ?? new URLSearchParams(),
        header,
        context: requestContext,
        principal,
        ...(actor === undefined ? {} : { actor }),
        authorizer,
        body,
        signal: controller.signal,
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
      });
      const access = route.access;
      if (access !== undefined) {
        // ADR-0014 decision 2, on a route where only some requests need it. First, as for a route
        // that always does: a stale session learns nothing about the resource or a stored answer
        if (access.recentAuthenticationWhen?.(apiRequest) === true) {
          if (principal.kind !== 'authenticated') throw new AppError(AUTH_REQUIRED);
          requireRecentAuthentication(principal, { now: wallClock() });
        }
        // ADR-0011 S5: after the body and before any transaction or handler, under the deadline,
        // so a denied request runs nothing and a replay is authorised again. The resource function
        // fails closed with what it threw (its owner's 404, an outage's retryable code).
        const resource =
          access.resource === undefined
            ? undefined
            : await underDeadline(
                Promise.resolve().then(() => access.resource?.(apiRequest)),
                controller.signal,
              );
        // FIX-ID-007 (ADR-0012 R9 amendment): the organization the owning domain confirmed, if the
        // route declares a resolver; `undefined` is passed as absent, so the authoriser denies
        const organizationId =
          access.organization === undefined
            ? undefined
            : await underDeadline(
                Promise.resolve().then(() => access.organization?.(apiRequest)),
                controller.signal,
              );
        await underDeadline(
          authorize(
            {
              principal,
              permission: access.permission,
              ...(resource === undefined ? {} : { resource }),
              ...(organizationId === undefined ? {} : { organizationId }),
            },
            { authorizer },
          ),
          controller.signal,
        );
      }
      if (early !== undefined) {
        await underDeadline(
          Promise.resolve().then(() => early(apiRequest)),
          controller.signal,
        );
      }
      if (route.stream !== undefined) {
        const stream = route.stream;
        const streamSettings = settings.stream;
        if (streamSettings === undefined) {
          // createRequestListener makes this unreachable; fail closed if it ever is not.
          throw new Error('a stream route was reached without its settings');
        }
        const resource = readStreamResource(stream.resource(apiRequest));
        if (resource === undefined) throw new AppError(API_ROUTE_NOT_FOUND);
        // Authorised before any byte, under the deadline; refusals are the standard envelope (D2, D3).
        await underDeadline(
          authorize(
            {
              principal,
              permission: stream.permission,
              // FIX-OPSW-014 D-1: a platform-wide key is checked on no resource
              ...(stream.scope === 'platform' ? {} : { resource }),
            },
            { authorizer },
          ),
          controller.signal,
        );
        // a client that left during authorisation gets no stream, and none opens once shutdown began
        if (clientGone()) throw new ClientDisconnected();
        if (streams.closed || streams.size >= streamSettings.maxStreams) {
          throw new AppError(API_STREAM_CAPACITY);
        }
        clearTimeout(deadline); // only an opened stream leaves the request deadline (D3)
        status = 200;
        streamOutcome = await runStatusStream({
          response,
          context,
          resource,
          notifier: stream.notifier,
          settings: streamSettings,
          registry: streams,
          headers: cors.headers,
        });
        if (streamOutcome === 'failed') {
          // nothing more could be written; logged, counted and reported as the unexpected failure it is
          status = 500;
          failure = toAppError(new Error('status stream failed'));
        }
      } else if (route.auth === 'signature') {
        const webhook = route.webhook;
        if (webhook === undefined || rawBody === undefined || database === undefined) {
          // defineRoute and createRequestListener make this unreachable; fail closed if it ever is not.
          throw new Error('a webhook route was reached without its verifier, body or database');
        }
        // The fingerprint is taken before the verifier sees the bytes, so nothing it does can change it.
        const fingerprint = bodyFingerprint(rawBody);
        // Verified before any statement: a refused delivery records and applies nothing (D5, D7).
        // FIX-COM-006 review C2: verifyDelivery registers the event as verified, for its consumers
        const event = await underDeadline(
          verifyDelivery(webhook.verifier, Object.freeze({ rawBody, header }), {
            correlationId: context.correlation_id,
            cancellation: controller.signal,
          }),
          controller.signal,
        );
        const handle = route.handle;
        const receipt = { source: webhook.source, eventId: event.eventId, fingerprint };
        // FIX-COM-006 review B1: work a webhook handler asks to run once the receipt has committed
        // (never a second connection inside the receipt's transaction); dropped on a rollback
        const webhookHooks: (() => Promise<void> | void)[] = [];
        const afterCommit = (hook: () => Promise<void> | void): void => {
          webhookHooks.push(hook);
        };
        // G-COM-005-62: the provider may not send its report again, so this waits longer for a lock
        const receiving = database.transaction(
          (transaction) =>
            receiveOnce(transaction, receipt, () =>
              handle(Object.freeze({ ...apiRequest, webhook: event, transaction, afterCommit })),
            ),
          AFTER_OUTSIDE,
        );
        // FIX-COM-006 third review Maj3: the hooks follow the COMMIT, not the answer, so a request
        // deadline that fires while the receipt is still committing never drops them; a rollback or a
        // duplicate runs none. A failure is logged and changes nothing (the owner's sweep redoes it).
        const pending = receiving.then(
          async (received) => {
            if (received.outcome !== 'applied') return;
            for (const hook of webhookHooks) {
              try {
                await hook();
              } catch (error) {
                logger.warn('api after-commit hook failed', {
                  request_id: context.request_id,
                  correlation_id: context.correlation_id,
                  operation_id: route.operationId,
                  ...describeError(error),
                });
              }
            }
          },
          () => undefined,
        );
        afterCommitInFlight.add(pending);
        void pending.finally(() => afterCommitInFlight.delete(pending));
        const outcome = await underDeadline(receiving, controller.signal);
        // One acknowledgement for every accepted delivery, first or repeated, so a provider sees the
        // same answer whatever the timing; the handler's own result is not sent (D8, amended in review).
        const duplicate = outcome.outcome === 'duplicate';
        webhookOutcome = !duplicate
          ? 'accepted'
          : outcome.sameBody
            ? 'duplicate'
            : 'duplicate-differs';
        status = writeSuccess(
          response,
          context,
          { status: 202, data: { event_id: event.eventId, duplicate } },
          cors.headers,
        );
      } else if (route.idempotency === 'exclusive') {
        // FIX-DIAG-013 O-3: one running request per caller and key; nothing is stored or replayed. The
        // key is given back when the work has settled, not when the deadline answered the client.
        if (key === undefined || database === undefined || principal.kind !== 'authenticated') {
          // defineRoute and createRequestListener make this unreachable; fail closed if it ever is not.
          throw new Error('an exclusive route was reached without its key, database or identity');
        }
        let paidFailure: ErrorDefinition | undefined;
        const answerFailuresWith = (definition: ErrorDefinition): void => {
          // what the shared client repeats by itself (`runCommand`) must not follow a paid call
          if (definition.retryable || definition.status === 503 || definition.status === 429) {
            throw new TypeError('answerFailuresWith needs an error a client does not retry');
          }
          paidFailure = definition;
        };
        const result = await underDeadline(
          runExclusive(
            database,
            {
              operationId: route.operationId,
              key,
              actor: principal.identity,
              leaseMs: Math.min(
                MAX_LEASE_MS,
                settings.requestTimeoutMs * EXCLUSIVE_LEASE_DEADLINES,
              ),
            },
            async () => {
              const leave = route.admission?.();
              try {
                return await route.handle(
                  Object.freeze({
                    ...apiRequest,
                    ...(early === undefined ? {} : { body: await readBodyOf(route) }),
                    answerFailuresWith,
                  }),
                );
              } finally {
                leave?.();
              }
            },
          ),
          controller.signal,
        ).catch((cause: unknown) => {
          if (
            paidFailure === undefined ||
            (cause instanceof AppError && cause.code === paidFailure.code)
          ) {
            throw cause;
          }
          throw new AppError(paidFailure, { cause });
        });
        if (onceOf(result) !== undefined) {
          throw new Error('a route without an idempotency record returned a one-time field');
        }
        status = writeSuccess(response, context, result, cors.headers);
      } else if (route.idempotency !== 'required') {
        const result = await underDeadline(
          afterwards(route, apiRequest, endsAt, route.handle(apiRequest)),
          controller.signal,
        );
        if (onceOf(result) !== undefined) {
          // a one-time field has meaning only beside an idempotency record (FIX-ID-007); fail closed
          throw new Error('a route without an idempotency record returned a one-time field');
        }
        status = writeSuccess(response, context, result, cors.headers);
      } else {
        if (key === undefined || database === undefined || principal.kind !== 'authenticated') {
          // defineRoute and createRequestListener make this unreachable; fail closed if it ever is not.
          throw new Error('an idempotent route was reached without its key, database or identity');
        }
        const actor = principal.identity;
        const handle = route.handle;
        const operationId = route.operationId;
        const fingerprint = requestFingerprint({
          method: route.method,
          operationId: route.operationId,
          params,
          query: [...apiRequest.query.entries()],
          body,
        });
        // FIX-HOME-006 R2: what the handler asks to run once its transaction has committed
        const afterCommitHooks: (() => Promise<void> | void)[] = [];
        const afterCommit = (hook: () => Promise<void> | void): void => {
          afterCommitHooks.push(hook);
        };
        // FIX-ID-007: a one-time field the handler returned beside the stored data (never stored)
        let once: Readonly<Record<string, JsonValue>> | undefined;
        // G-COM-002-7: before the transaction and once, however often the unit of work is retried
        if (route.beforeTransaction !== undefined) {
          await underDeadline(
            route.beforeTransaction(Object.freeze({ ...apiRequest })),
            controller.signal,
          );
        }
        // The transaction outlives a deadline: a late success still commits and a retry replays it.
        // FIX-FUL-002: an opted-in route re-runs the WHOLE unit of work in a fresh transaction after a
        // serialization failure and after that code only; whatever a rolled-back attempt gathered is reset
        const outcome = await underDeadline(
          afterwards(
            route,
            apiRequest,
            endsAt,
            retryOnSerializationFailure(route.serializationRetries, () => {
              afterCommitHooks.length = 0;
              once = undefined;
              return database.transaction((transaction) =>
                runIdempotent(transaction, { operationId, key, actor, fingerprint }, async () => {
                  const answered = await handle(
                    Object.freeze({ ...apiRequest, transaction, afterCommit }),
                  );
                  once = onceOf(answered);
                  return asStored(answered);
                }),
              );
            }),
          ),
          controller.signal,
        );
        idempotency = outcome.outcome;
        const stored = asResponse(outcome.result);
        status = writeSuccess(
          response,
          context,
          outcome.outcome === 'applied' ? withOnce(stored, once) : stored,
          outcome.outcome === 'replayed'
            ? { ...cors.headers, 'idempotency-replayed': 'true' }
            : cors.headers,
        );
        // FIX-COM-002 review M1: a route that opted in re-runs its own idempotent follow-up after a
        // REPLAYED key (the first attempt may have committed past its deadline, or stopped, before
        // its after-commit hooks ran). Opt-in only; logged and inert on failure, as the hooks are.
        if (outcome.outcome === 'replayed' && route.afterReplay !== undefined) {
          try {
            await route.afterReplay(
              Object.freeze({ ...apiRequest }),
              (stored as { readonly data?: JsonValue }).data ?? null,
            );
          } catch (error) {
            logger.warn('api after-replay step failed', {
              request_id: context.request_id,
              correlation_id: context.correlation_id,
              operation_id: operationId,
              ...describeError(error),
            });
          }
        }
        // The hooks run after the response, only for an applied (committed) result; a replay ran no
        // handler. Each failure is logged under the request's identifiers and changes nothing.
        if (outcome.outcome === 'applied') {
          for (const hook of afterCommitHooks) {
            try {
              await hook();
            } catch (error) {
              logger.warn('api after-commit hook failed', {
                request_id: context.request_id,
                correlation_id: context.correlation_id,
                operation_id: operationId,
                ...describeError(error),
              });
            }
          }
        }
      }
    }
  }

  /**
   * G-COM-005-10: `work`, and the step of a route that opted in when it fails. Inside the deadline's race, so a
   * refusal that comes after the deadline has the step too. The step has a limit of its own: a slow one must not
   * turn a clear refusal into "the outcome is not known". It is then no longer waited for and may still end well.
   */
  async function afterwards<T>(
    route: RouteDefinition,
    request: ApiRequest,
    /** When the deadline of the request comes, on the clock of `performance`. */
    endsAt: number,
    work: Promise<T>,
  ): Promise<T> {
    try {
      return await work;
    } catch (failure) {
      if (route.afterRefusal !== undefined) {
        try {
          const left = endsAt - performance.now();
          await within(
            // half of what is left at most, so that the refusal itself is still answered in time
            left > 0 ? Math.min(AFTER_REFUSAL_MS, left / 2) : AFTER_REFUSAL_MS,
            route.afterRefusal(Object.freeze({ ...request }), failure),
          );
        } catch (error) {
          logger.error('api after-refusal step failed', {
            request_id: request.context.request_id,
            correlation_id: request.context.correlation_id,
            operation_id: route.operationId,
            ...describeError(error),
          });
        }
      }
      throw failure;
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const startedAt = now();
    const header = headerGetter(request.headers);
    let established: EstablishedRequestContext | undefined;
    let cors = NO_REQUEST_CORS;
    try {
      const url = parseRequestTarget(request.url);
      cors = requestCors(corsPolicy, request.method ?? '', url, header);
      established = establishRequestContext(header, deps.generateId);
      const current = established;
      const currentCors = cors;
      await runWithContext(current.context, () =>
        telemetry.span(
          'http.request',
          () => serve(request, response, header, current, url, currentCors, startedAt),
          (serverFailure) => serverFailure, // a request answered 5xx is an error span
        ),
      );
    } catch (thrown) {
      // Only a programming error reaches here (an identifier generator or a response writer that
      // broke). The client still gets the standard unexpected failure under the request's own
      // identifiers when they were established, under fresh ones only when establishing them failed.
      const context = (established ?? establishRequestContext(() => undefined)).context;
      const translated = writeFailure(response, context, thrown, cors.headers);
      logger.error('api request pipeline failed', {
        request_id: context.request_id,
        correlation_id: context.correlation_id,
        method: request.method ?? '',
        status: translated.status,
        duration_ms: Math.max(0, Math.round(now() - startedAt)),
        error_code: translated.error.code,
      });
      try {
        requests.add(1, requestLabels(undefined, request.method ?? '', translated.status));
        telemetry.reportError(thrown, { operation: 'api.pipeline' });
      } catch {
        // telemetry never fails the request it observes
      }
    }
  }

  const listener = (request: IncomingMessage, response: ServerResponse): void => {
    handle(request, response).catch(() => {
      response.destroy();
    });
  };
  return Object.assign(listener, {
    closeStreams(): void {
      streams.endAll('shutdown');
    },
    async drainAfterCommit(graceMs: number): Promise<void> {
      if (afterCommitInFlight.size === 0) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.allSettled([...afterCommitInFlight]),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, Math.max(0, graceMs));
        }),
      ]);
      clearTimeout(timer);
    },
  });
}
