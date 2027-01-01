import {
  type AuthorizationResource,
  type Authorizer,
  type PermissionDefinition,
  type Principal,
  SESSION_AGE_RULES,
  type SessionAgeRule,
  isPermissionDefinition,
} from '@fixora/platform-auth';
import type { Transaction } from '@fixora/platform-database';
import { type ErrorDefinition, isErrorCode } from '@fixora/platform-errors';
import type { RequestContext } from '@fixora/platform-observability';
import type { StatusNotifier, StreamResource } from '@fixora/platform-realtime';
import {
  type VerifiedWebhook,
  type WebhookNamespace,
  type WebhookVerifier,
  isWebhookVerifier,
  webhookPath,
  webhookSource,
} from '@fixora/platform-webhooks';
import { type JsonValue, isRecord } from '@fixora/shared-types';

import type { ResolvedActor } from './actor.js';
import { MAX_SERIALIZATION_RETRIES } from './serialization-retry.js';
import type { HeaderGetter } from './headers.js';

/** The methods a route may declare (API & Contract Specification section 7). */
export const HTTP_METHODS = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const);
export type HttpMethod = (typeof HTTP_METHODS)[number];

export function isHttpMethod(value: unknown): value is HttpMethod {
  return HTTP_METHODS.some((method) => method === value);
}

/**
 * Whether an anonymous principal may use the route; `authenticated` runs `requireAuthenticated`;
 * `signature` is a provider webhook (FIX-API-005), authenticated by its verifier instead of a bearer
 * credential: the pipeline runs no bearer authentication and the principal stays anonymous.
 */
export type RouteAuth = 'anonymous' | 'authenticated' | 'signature';

/**
 * Whether the pipeline reads and parses a JSON body for the handler, or, on a webhook route only,
 * reads the exact bytes for the signature check (`raw`, FIX-API-005) under the same size limit.
 */
export type RouteBody = 'none' | 'json' | 'raw';

/**
 * A provider webhook (FIX-API-005, decisions D2 and D3): the namespace and provider fix the one path
 * the route may have, `/webhooks/<namespace>/<provider>`, and the verifier is the provider adapter
 * that proves and normalises each delivery before anything is recorded.
 */
export interface RouteWebhook {
  readonly namespace: WebhookNamespace;
  readonly provider: string;
  readonly verifier: WebhookVerifier;
}

/**
 * A status stream (FIX-API-006, decisions D2 to D4): the permission the caller must hold on the
 * resource the stream shows, the resource itself from the request (its path parameters), and the
 * notifier its notices arrive through. The pipeline authorises before the stream opens, so no stream
 * route can skip authorisation, and sends only `sync` and `changed` events, never state.
 */
export interface RouteStream {
  readonly permission: PermissionDefinition;
  readonly resource: (request: ApiRequest) => StreamResource;
  readonly notifier: StatusNotifier;
  /**
   * What the permission is checked on (FIX-OPSW-014 D-1). `resource` (the default): the stream's own
   * resource. `platform`: no resource, for a key that is declared with no resource type (a staff key
   * held platform-wide, which the authoriser allows on no resource only); the stream still shows
   * only its own resource's notices.
   */
  readonly scope?: 'resource' | 'platform';
}

/**
 * What an `authenticated` route requires (ADR-0011 S5; FIX-ID-002 decision D3, which closes
 * FIX-PLAT-005 finding Z-8): the declared permission, and the resource it is checked on. The
 * pipeline authorises after the body and the expected version are read and before any transaction
 * opens or the handler runs, so a denied request runs nothing and a replay is authorised again.
 * `resource` receives the request with its resolved actor and may be async (it may read a query
 * facade, ADR-0011 R1); it returns the resource, or `undefined` when the permission targets none. A
 * resource function that throws fails the request with what it threw: an unknown resource answers
 * its owner's 404 code, an outage its retryable code. `allowUnregistered` lets a principal that no
 * internal user maps yet through to the authoriser (registration and `GET /me` only); without it
 * such a principal is refused with `API_ACTOR_NOT_REGISTERED` before anything is read.
 */
export interface RouteAccess {
  readonly permission: PermissionDefinition;
  readonly resource?: (
    request: ApiRequest,
  ) => AuthorizationResource | undefined | Promise<AuthorizationResource | undefined>;
  readonly allowUnregistered?: boolean;
  /**
   * The organization the action happens in, resolved from the owning domain's facade (ADR-0012 R9
   * amendment of 2026-11-07, mechanism (a); FIX-ID-007). The pipeline calls it after `resource`,
   * before any transaction, under the request deadline, and passes what it returns to `authorize`
   * as `organizationId`. Return `undefined` when the owner does not confirm the organization
   * (unknown, closed): the authoriser then holds nothing and denies. A thrown error fails the
   * request with what it threw (an outage's retryable code), so nothing is granted and nothing is
   * written. Never return a client value that the owning domain did not confirm.
   */
  readonly organization?: (request: ApiRequest) => string | undefined | Promise<string | undefined>;
  /**
   * ADR-0014 decision 2: the route needs a sign-in within `RECENT_AUTHENTICATION_WINDOW_MS`
   * (15 minutes, OD-HO-001-04 item 6); a stale session or one the provider did not time is refused
   * `AUTH_RECENT_SIGN_IN_REQUIRED` before anything is read. The founder's list of such actions
   * (staff power actions, account closure, sign-in changes, money) is declared by the requirement
   * that builds each route.
   */
  readonly recentAuthentication?: boolean;
  /**
   * The same rule for a route where only some requests need it: when this answers `true` for the
   * request, a stale session is refused `AUTH_RECENT_SIGN_IN_REQUIRED` once the body is read and before
   * the resource, the organization, the permission or a stored answer is looked at. It reads the
   * request only. Pinned by operation in `apps/api/src/staff-routes.test.ts`.
   */
  readonly recentAuthenticationWhen?: (request: ApiRequest) => boolean;
  /** ADR-0014 decision 3: `'multi'` needs two distinct factor kinds (staff consoles). */
  readonly requiredFactors?: 'multi';
  /**
   * ADR-0014 amendment of 2026-11-07 (FIX-SEC-004): `'staff'` refuses a session that began more than
   * `STAFF_SESSION_MAX_AGE_MS` (8 hours, OD-HO-001-04 item 7) ago, or whose start the provider did
   * not report, with `AUTH_SESSION_TOO_OLD` before anything is read. Every staff route declares it
   * beside `requiredFactors` (`apps/api/src/staff-routes.test.ts`). `'technician'` is the same
   * refusal at `TECHNICIAN_SESSION_MAX_AGE_MS` (12 hours, OD-HO-001-04 item 7; founder round 10,
   * 2026-11-09), declared by the technician self routes (`apps/api/src/routes/supply.ts`).
   */
  readonly sessionAge?: SessionAgeRule;
}

/** The access declaration as composed: `allowUnregistered` resolved to a boolean. */
export interface RouteAccessDefinition {
  readonly permission: PermissionDefinition;
  readonly resource:
    | ((
        request: ApiRequest,
      ) => AuthorizationResource | undefined | Promise<AuthorizationResource | undefined>)
    | undefined;
  readonly allowUnregistered: boolean;
  /** FIX-ID-007: the organization resolver, if the route declares one. */
  readonly organization:
    ((request: ApiRequest) => string | undefined | Promise<string | undefined>) | undefined;
  /** ADR-0014 decision 2, resolved to a boolean. */
  readonly recentAuthentication: boolean;
  /** The requests that need it, on a route where not every one does. */
  readonly recentAuthenticationWhen: ((request: ApiRequest) => boolean) | undefined;
  /** ADR-0014 decision 3. */
  readonly requiredFactors: 'multi' | undefined;
  /** ADR-0014 amendment of 2026-11-07. */
  readonly sessionAge: SessionAgeRule | undefined;
}

/** A webhook route as composed: its marker source (`<namespace>.<provider>`) resolved once. */
export interface RouteWebhookDefinition extends RouteWebhook {
  readonly source: string;
}

/**
 * Whether an externally retried request runs at most once per caller and `Idempotency-Key`
 * (FIX-API-003). `required` is allowed only on an authenticated POST, PUT, PATCH or DELETE route; its
 * handler runs inside one transaction the pipeline opens and receives it as `request.transaction`,
 * through which every effect must go, so the idempotency record and the effects commit together.
 * The transaction writes the tables of one domain schema at most, plus the `platform` audit,
 * outbox and idempotency rows (ADR-0011 T1). The one sanctioned effect outside it is a synchronous
 * provider command under ADR-0011 S3, which commits in its own transaction before the handler
 * writes any domain row.
 *
 * `exclusive` (FIX-DIAG-013, O-3) also requires the key, and only refuses a second request with it
 * while the first is running (`runExclusive`). Nothing is replayed or stored and the pipeline opens no
 * transaction around the handler: for an operation that calls a provider and whose answer must not
 * be kept.
 */
export type RouteIdempotency = 'none' | 'required' | 'exclusive';

/**
 * Whether a command carries the version it read (FIX-API-004; API & Contract Specification section
 * 9). `expected-version` is allowed only on a POST, PUT, PATCH or DELETE route with a `json` body: the
 * body must carry `expected_version`, an integer from 1 to 2147483647, which reaches the handler as
 * `request.expectedVersion` for `versionedUpdate` of `@fixora/platform-database`.
 */
export type RouteConcurrency = 'none' | 'expected-version';

/**
 * The rate-limit bucket an authenticated route counts against (FIX-SEC-002, decision D12). The
 * composed `RateLimiter` holds the bucket's rule; `createRequestListener` refuses a bucket it has no
 * rule for. The pipeline counts after authentication and before the idempotency key and the body, so
 * a limited request is refused before anything is read or run. No route binds a bucket yet: the
 * first requirement that does supplies its rule and composes the limiter.
 */
export interface RouteRateLimit {
  readonly bucket: string;
}

/** A bucket name: the Redis key-segment grammar of `@fixora/platform-queues`, at most 128 characters. */
const RATE_LIMIT_BUCKET = /^[a-z0-9][a-z0-9_.-]{0,127}$/;

/** The versioned prefix of the transactional API (API & Contract Specification section 2). */
export const API_PREFIX = '/api/v1';

/**
 * The two namespaces the Initial Deployment Specification places outside the versioned API: the
 * health endpoints of section 49 (FIX-OBS-001) and the provider webhooks of section 26 (FIX-API-005).
 * Every other route lives under `API_PREFIX`.
 */
export const UNVERSIONED_PREFIXES = Object.freeze(['/health', '/webhooks'] as const);

/** What a handler receives: the request as the pipeline established it, nothing of the framework. */
export interface ApiRequest {
  readonly method: HttpMethod;
  /** The request path without the query string. */
  readonly path: string;
  /** The `:param` captures of the route, percent-decoded. */
  readonly params: Readonly<Record<string, string>>;
  readonly query: URLSearchParams;
  readonly header: HeaderGetter;
  readonly context: RequestContext;
  /** Anonymous or authenticated; on an `authenticated` route always the latter. */
  readonly principal: Principal;
  /**
   * On an `authenticated` route: the internal actor the verified identity maps to (FIX-ID-002 D4).
   * Always a `user` unless the route's access declaration allows an unregistered principal. Its id
   * is also `actor_id` of the ambient context, so every log line of the request carries it.
   */
  readonly actor?: ResolvedActor;
  /**
   * The one authoriser the bootstrap composed. The pipeline has already authorised the route's
   * `access` declaration before the handler runs (ADR-0011 S5). A handler uses this only to
   * authorise a further resource it discovers; from inside `request.transaction` that call falls
   * under ADR-0011 P1. Domain code never holds the authoriser.
   */
  readonly authorizer: Authorizer;
  /** The parsed JSON body on a `json` route; `undefined` otherwise. The handler validates its shape. */
  readonly body: unknown;
  /** Aborts when the request deadline passes; a long handler should observe it. */
  readonly signal: AbortSignal;
  /**
   * On an `exclusive` route only (FIX-DIAG-013): called just before an outside call that is paid for.
   * From then on every failure of this request, its deadline included, is answered with `failure`,
   * which a client must not repeat by itself: nothing is remembered, so a repeat pays again.
   */
  readonly answerFailuresWith?: (failure: ErrorDefinition) => void;
  /**
   * On an idempotent route only: the transaction the idempotency record lives in. Every effect of
   * the handler goes through it; an effect outside the database is not covered (FIX-API-003 D2).
   * It writes one domain schema at most (ADR-0011 T1); the one sanctioned effect outside it is a
   * synchronous provider command under ADR-0011 S3, committed before any domain row is written.
   */
  readonly transaction?: Transaction;
  /**
   * On an idempotent route and, since FIX-COM-006 (review B1), on a webhook route: registers work to
   * run once `transaction` has committed and the
   * handler's result was applied (FIX-HOME-006 R2): a metric read from committed rows, for example.
   * A hook never runs on a rollback or a replay, runs after the response is written, and a failure
   * is logged and changes nothing. It is not covered by the idempotency record: nothing that must
   * happen exactly once belongs here (that is the outbox).
   */
  readonly afterCommit?: (hook: () => Promise<void> | void) => void;
  /** On a route with `concurrency: 'expected-version'` only: the body's validated `expected_version`. */
  readonly expectedVersion?: number;
  /**
   * On a webhook route only: the verified, normalised provider event. Its handler runs once per
   * provider event id, in `request.transaction`, with the receipt marker (FIX-API-005 D6, D7). The
   * handler records the owning domain's provider event and appends its events; a delivery the domain
   * rejects for good is recorded as rejected and returned normally, because a thrown error rolls the
   * receipt back and makes the provider retry. Its result is not sent: every accepted delivery is
   * answered `202 { event_id, duplicate }`.
   */
  readonly webhook?: VerifiedWebhook;
}

/** What a handler returns: a resource with a success status, or nothing (204). */
export type ApiResponse =
  | {
      readonly status?: 200 | 201 | 202;
      readonly data: JsonValue;
      /**
       * Fields merged into `data` for the first answer only and never stored (FIX-ID-007 AC-05,
       * AC-13): an idempotent route stores `data` in its idempotency record and replays it, so a
       * one-time secret that must reach the caller once travels here. A replay answers `data`
       * alone. Allowed on an idempotent route only; the value must be a JSON object.
       */
      readonly once?: Readonly<Record<string, JsonValue>>;
    }
  | { readonly status: 204 };

export type RouteHandler = (request: ApiRequest) => Promise<ApiResponse>;

export interface RouteInput {
  readonly method: HttpMethod;
  /** An absolute pattern with literal segments and `:param` segments, under `API_PREFIX` or an unversioned namespace. */
  readonly path: string;
  /** The stable operation name the OpenAPI document (FIX-API-002) will carry; unique per router. */
  readonly operationId: string;
  readonly auth: RouteAuth;
  readonly body?: RouteBody;
  /** `required` makes the route idempotent (FIX-API-003); `none` by default. */
  readonly idempotency?: RouteIdempotency;
  /**
   * The route's own bound on its JSON body, in place of `API_BODY_LIMIT_BYTES` (FIX-DIAG-013, O-1);
   * only with `beforeBody`, so a larger body is never read for a caller nobody has checked.
   */
  readonly bodyLimitBytes?: number;
  /**
   * Refuses a request before its body is read (FIX-DIAG-013). With it, the route's `access` is
   * authorised first, then this runs, then the body is read; `request.body` is `undefined` here, so
   * neither may use it. Only on an `exclusive` route with a JSON body.
   */
  readonly beforeBody?: RouteGate;
  /**
   * The limit of the paid outside call of an `exclusive` route (FIX-DIAG-013). A server whose request
   * deadline does not outlast it is not built: the answer would be lost after it was paid for.
   */
  readonly outsideCallTimeoutMs?: number;
  /**
   * Bounds how many requests of an `exclusive` route run at once in this process (FIX-DIAG-013): called
   * before the body is read, it throws to refuse and otherwise answers how to leave. The pipeline
   * leaves when the work has settled, so an answer the deadline gave earlier frees nothing early.
   */
  readonly admission?: RouteAdmission;
  /** `expected-version` makes the route a versioned command (FIX-API-004); `none` by default. */
  readonly concurrency?: RouteConcurrency;
  /**
   * How many times the whole unit of work is retried in a FRESH transaction after
   * `DATABASE_SERIALIZATION_FAILURE` (and only after that code); 0 by default, at most
   * `MAX_SERIALIZATION_RETRIES`. Only on an idempotent route, where a retry is safe.
   */
  readonly serializationRetries?: number;
  /** Required exactly when `auth` is `signature` (FIX-API-005). */
  readonly webhook?: RouteWebhook;
  /** Makes the route a status stream (FIX-API-006); such a route has no `handle`. */
  readonly stream?: RouteStream;
  /** A health probe (FIX-OBS-001, decision D5): its successful request line is logged at debug. */
  readonly probe?: boolean;
  /**
   * Counts each request against a rate-limit bucket (FIX-SEC-002, decision D12); only on an
   * authenticated route that is neither a stream nor a probe.
   */
  readonly rateLimit?: RouteRateLimit;
  /**
   * Required on every `authenticated` route that is not a stream (ADR-0011 S5); refused on an
   * `anonymous` or `signature` route and on a stream, which declares its permission in `stream`.
   */
  readonly access?: RouteAccess;
  /**
   * The domain error definitions the handler or the resource function may raise, for the published
   * error catalog (`x-fixora-error-codes`, FIX-ID-002 D13); the codes the pipeline itself can answer
   * are not listed here. Unique codes.
   */
  readonly errors?: readonly ErrorDefinition[];
  /** Required on every route except a stream route. */
  readonly handle?: RouteHandler;
  /**
   * FIX-COM-002 review M1, opt-in and only on an idempotent route: work to run after a REPLAYED key
   * has been answered (the handler did not run), given the request and the stored `data`. Absent on
   * every route that does not declare it, so no other route changes. Like `afterCommit`, it runs
   * outside any transaction, after the response, and a failure is logged and changes nothing; it is
   * for re-running work that is itself idempotent (a Commerce provider call left stranded when the
   * first attempt's after-commit step never ran).
   */
  readonly afterReplay?: RouteAfterReplay;
  /**
   * G-COM-002-7, opt-in and only on an idempotent route: work the handler's transaction may not hold open,
   * such as a question to a provider, run once per request after authorisation and before the
   * transaction. It also runs for a key that will be replayed, so it must be safe to repeat, and it
   * decides nothing: the handler does. A failure answers the request and no transaction is opened.
   */
  readonly beforeTransaction?: RouteBeforeTransaction;
  /**
   * G-COM-005-10, opt-in and only on a route that changes something: runs when the handler's own work failed, once
   * its transaction has rolled back, and before the answer. For what must outlive a refusal, such as an audit
   * row, in a transaction of its own. It decides nothing: its failure is logged, as is one that takes
   * longer than `AFTER_REFUSAL_MS`, and the answer is the handler's.
   */
  readonly afterRefusal?: RouteAfterRefusal;
}

export type RouteBeforeTransaction = (request: ApiRequest) => Promise<void>;

export type RouteAfterRefusal = (request: ApiRequest, failure: unknown) => Promise<void>;

export type RouteGate = (request: ApiRequest) => Promise<void>;

/** Enters, or throws; the answer leaves. See `RouteInput.admission`. */
export type RouteAdmission = () => () => void;

export type RouteAfterReplay = (request: ApiRequest, data: JsonValue) => Promise<void> | void;

export interface RouteDefinition {
  readonly method: HttpMethod;
  readonly path: string;
  readonly operationId: string;
  readonly auth: RouteAuth;
  readonly body: RouteBody;
  readonly idempotency: RouteIdempotency;
  /** FIX-DIAG-013: present only on a route that declared its own body limit. */
  readonly bodyLimitBytes?: number;
  /** FIX-DIAG-013: present only on a route that is checked before its body is read. */
  readonly beforeBody?: RouteGate;
  /** FIX-DIAG-013: present only on a route that declared the limit of its paid outside call. */
  readonly outsideCallTimeoutMs?: number;
  /** How a request enters and leaves the route's bound on requests at once. */
  readonly admission?: RouteAdmission;
  readonly concurrency: RouteConcurrency;
  /** Retries of the whole unit of work after a serialization failure; 0 unless the route opts in. */
  readonly serializationRetries: number;
  /** Present exactly on a `signature` route. */
  readonly webhook: RouteWebhookDefinition | undefined;
  /** Present exactly on a status-stream route. */
  readonly stream: RouteStream | undefined;
  /** True on a health probe route. */
  readonly probe: boolean;
  /** The bucket a rate-limited route counts against; absent otherwise. */
  readonly rateLimit: RouteRateLimit | undefined;
  /** Present exactly on an `authenticated` route that is not a stream. */
  readonly access: RouteAccessDefinition | undefined;
  /** The domain errors the route declares it may raise; empty when none. */
  readonly errors: readonly ErrorDefinition[];
  /** On a stream route a function that is never called: the pipeline runs the stream itself. */
  readonly handle: RouteHandler;
  /** FIX-COM-002 review M1: present only on an idempotent route that opted in. */
  readonly afterReplay?: RouteAfterReplay;
  /** G-COM-002-7: present only on an idempotent route that opted in. */
  readonly beforeTransaction?: RouteBeforeTransaction;
  /** G-COM-005-10: present only on a route that opted in. */
  readonly afterRefusal?: RouteAfterRefusal;
}

const WEBHOOKS_PREFIX = '/webhooks';

/**
 * The grammar of a path and an operation id. The OpenAPI contract pipeline (FIX-API-002) declares the
 * same grammar with `{param}` for a parameter; the API's contract test asserts the two agree.
 */
export const ROUTE_GRAMMAR = Object.freeze({
  literalSegment: /^[a-z0-9][a-z0-9-]*$/,
  parameterName: /^[a-z][A-Za-z0-9_]*$/,
  operationId: /^[a-zA-Z][A-Za-z0-9_.-]{0,127}$/,
});
const LITERAL_SEGMENT = ROUTE_GRAMMAR.literalSegment;
const PARAM_SEGMENT = /^:[a-z][A-Za-z0-9_]*$/;
const OPERATION_ID = ROUTE_GRAMMAR.operationId;
const MAX_PATH_LENGTH = 2048;

type Segment =
  | { readonly kind: 'literal'; readonly value: string }
  | { readonly kind: 'param'; readonly name: string };

function underPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/** Parses a route pattern into segments, or throws a `TypeError` naming the problem (never a request value). */
function parsePattern(path: string): Segment[] {
  if (!path.startsWith('/') || (path.length > 1 && path.endsWith('/'))) {
    throw new TypeError(`defineRoute: path "${path}" must be absolute without a trailing slash`);
  }
  if (!underPrefix(path, API_PREFIX) && !UNVERSIONED_PREFIXES.some((p) => underPrefix(path, p))) {
    throw new TypeError(
      `defineRoute: path "${path}" must lie under ${API_PREFIX} (API & Contract Specification section 2) or under ${UNVERSIONED_PREFIXES.join(' or ')} (Initial Deployment Specification sections 26 and 49)`,
    );
  }
  const names = new Set<string>();
  return path
    .slice(1)
    .split('/')
    .map((raw): Segment => {
      if (PARAM_SEGMENT.test(raw)) {
        const name = raw.slice(1);
        if (names.has(name)) {
          throw new TypeError(`defineRoute: path "${path}" declares the parameter "${name}" twice`);
        }
        names.add(name);
        return { kind: 'param', name };
      }
      if (LITERAL_SEGMENT.test(raw)) return { kind: 'literal', value: raw };
      throw new TypeError(
        `defineRoute: path "${path}" has a segment "${raw}" that is neither lower-case letters, digits and hyphens nor a :param`,
      );
    });
}

/**
 * Declares one route (FIX-API-001, decision D4). Validation is fail-fast at composition time, so a
 * misdeclared route is a programming error of the module that mounts it, never a runtime answer.
 */
export function defineRoute(input: RouteInput): RouteDefinition {
  const candidate: unknown = input;
  if (!isRecord(candidate)) throw new TypeError('defineRoute: input must be an object');
  const {
    method,
    path,
    operationId,
    auth,
    body,
    idempotency,
    concurrency,
    serializationRetries,
    webhook,
    stream,
    probe,
    rateLimit,
    access,
    errors,
    handle,
  } = candidate;
  if (!isHttpMethod(method)) {
    throw new TypeError(`defineRoute: method must be one of ${HTTP_METHODS.join(', ')}`);
  }
  if (typeof path !== 'string' || path.length > MAX_PATH_LENGTH) {
    throw new TypeError(
      `defineRoute: path must be a string of at most ${String(MAX_PATH_LENGTH)} characters`,
    );
  }
  parsePattern(path);
  if (typeof operationId !== 'string' || !OPERATION_ID.test(operationId)) {
    throw new TypeError(
      'defineRoute: operationId must start with a letter and contain letters, digits, ".", "_" or "-" (at most 128 characters)',
    );
  }
  if (auth !== 'anonymous' && auth !== 'authenticated' && auth !== 'signature') {
    throw new TypeError('defineRoute: auth must be "anonymous", "authenticated" or "signature"');
  }
  const bodyKind: unknown = body ?? 'none';
  if (bodyKind !== 'none' && bodyKind !== 'json' && bodyKind !== 'raw') {
    throw new TypeError('defineRoute: body must be "none", "json" or "raw" when given');
  }
  const idempotencyKind: unknown = idempotency ?? 'none';
  if (
    idempotencyKind !== 'none' &&
    idempotencyKind !== 'required' &&
    idempotencyKind !== 'exclusive'
  ) {
    throw new TypeError(
      'defineRoute: idempotency must be "none", "required" or "exclusive" when given',
    );
  }
  if (idempotencyKind !== 'none' && (auth !== 'authenticated' || method === 'GET')) {
    throw new TypeError(
      `defineRoute: idempotency "${idempotencyKind}" needs an authenticated POST, PUT, PATCH or DELETE route; keys are scoped by verified identity`,
    );
  }
  const retries: unknown = serializationRetries ?? 0;
  if (
    typeof retries !== 'number' ||
    !Number.isInteger(retries) ||
    retries < 0 ||
    retries > MAX_SERIALIZATION_RETRIES
  ) {
    throw new TypeError(
      `defineRoute: serializationRetries must be an integer from 0 to ${String(MAX_SERIALIZATION_RETRIES)}`,
    );
  }
  if (retries > 0 && idempotencyKind !== 'required') {
    throw new TypeError(
      'defineRoute: serializationRetries needs an idempotent route: only there is re-running the unit of work safe',
    );
  }
  const concurrencyKind: unknown = concurrency ?? 'none';
  if (concurrencyKind !== 'none' && concurrencyKind !== 'expected-version') {
    throw new TypeError('defineRoute: concurrency must be "none" or "expected-version" when given');
  }
  if (concurrencyKind === 'expected-version' && (method === 'GET' || bodyKind !== 'json')) {
    throw new TypeError(
      'defineRoute: concurrency "expected-version" needs a POST, PUT, PATCH or DELETE route with a json body carrying expected_version',
    );
  }
  const { bodyLimitBytes, beforeBody, outsideCallTimeoutMs, admission } = input;
  if (
    admission !== undefined &&
    (typeof admission !== 'function' || idempotencyKind !== 'exclusive')
  ) {
    throw new TypeError('defineRoute: admission is a function, only on an "exclusive" route');
  }
  if (
    outsideCallTimeoutMs !== undefined &&
    (!Number.isSafeInteger(outsideCallTimeoutMs) ||
      outsideCallTimeoutMs < 1 ||
      idempotencyKind !== 'exclusive')
  ) {
    throw new TypeError(
      'defineRoute: outsideCallTimeoutMs is a positive integer, only on an "exclusive" route',
    );
  }
  if (
    beforeBody !== undefined &&
    (typeof beforeBody !== 'function' || idempotencyKind !== 'exclusive' || bodyKind !== 'json')
  ) {
    throw new TypeError(
      'defineRoute: beforeBody is a function, only on an "exclusive" route with a json body',
    );
  }
  if (
    bodyLimitBytes !== undefined &&
    (!Number.isSafeInteger(bodyLimitBytes) || bodyLimitBytes < 1 || beforeBody === undefined)
  ) {
    throw new TypeError(
      'defineRoute: bodyLimitBytes is a positive integer, only on a route with beforeBody',
    );
  }
  const webhookRoute = defineWebhook(
    method,
    path,
    auth,
    bodyKind,
    idempotencyKind,
    concurrencyKind,
    webhook,
  );
  const streamRoute = defineStream(
    method,
    path,
    auth,
    bodyKind,
    idempotencyKind,
    concurrencyKind,
    stream,
  );
  if (streamRoute !== undefined) {
    if (handle !== undefined) throw new TypeError('defineRoute: a stream route has no handle');
  } else if (typeof handle !== 'function') {
    throw new TypeError('defineRoute: handle must be a function');
  }
  if (probe !== undefined && typeof probe !== 'boolean') {
    throw new TypeError('defineRoute: probe must be a boolean when given');
  }
  const rateLimitRoute = defineRateLimit(
    auth,
    streamRoute !== undefined,
    probe === true,
    rateLimit,
  );
  const accessRoute = defineAccess(auth, streamRoute !== undefined, access);
  const afterReplay: unknown = input.afterReplay;
  if (afterReplay !== undefined) {
    if (typeof afterReplay !== 'function') {
      throw new TypeError('defineRoute: afterReplay must be a function when given');
    }
    if (idempotencyKind !== 'required') {
      throw new TypeError(
        'defineRoute: afterReplay needs an idempotent route: only there is a key replayed',
      );
    }
  }
  const beforeTransaction: unknown = input.beforeTransaction;
  if (beforeTransaction !== undefined) {
    if (typeof beforeTransaction !== 'function') {
      throw new TypeError('defineRoute: beforeTransaction must be a function when given');
    }
    if (idempotencyKind !== 'required') {
      throw new TypeError(
        'defineRoute: beforeTransaction needs an idempotent route: only there is a transaction opened',
      );
    }
  }
  const afterRefusal: unknown = input.afterRefusal;
  if (afterRefusal !== undefined) {
    if (typeof afterRefusal !== 'function') {
      throw new TypeError('defineRoute: afterRefusal must be a function when given');
    }
    if (method === 'GET' || auth !== 'authenticated' || streamRoute !== undefined) {
      throw new TypeError(
        'defineRoute: afterRefusal needs an authenticated route that changes something',
      );
    }
  }
  const route: RouteDefinition = {
    method,
    path,
    operationId,
    auth,
    body: bodyKind,
    idempotency: idempotencyKind,
    concurrency: concurrencyKind,
    serializationRetries: retries,
    webhook: webhookRoute,
    stream: streamRoute,
    probe: probe === true,
    rateLimit: rateLimitRoute,
    access: accessRoute,
    errors: defineErrors(errors),
    handle: input.handle ?? STREAM_HANDLE,
    ...(bodyLimitBytes === undefined ? {} : { bodyLimitBytes }),
    ...(beforeBody === undefined ? {} : { beforeBody }),
    ...(outsideCallTimeoutMs === undefined ? {} : { outsideCallTimeoutMs }),
    ...(admission === undefined ? {} : { admission }),
    ...(afterReplay === undefined ? {} : { afterReplay: afterReplay as RouteAfterReplay }),
    ...(beforeTransaction === undefined
      ? {}
      : { beforeTransaction: beforeTransaction as RouteBeforeTransaction }),
    ...(afterRefusal === undefined ? {} : { afterRefusal: afterRefusal as RouteAfterRefusal }),
  };
  return Object.freeze(route);
}

/**
 * The access rules of `defineRoute` (ADR-0011 S5; FIX-ID-002 D3): every `authenticated` route that
 * is not a stream declares `access` with a `definePermission` permission, so no such route can skip
 * authorisation (closes FIX-PLAT-005 finding Z-8); an anonymous or webhook route has no principal
 * to authorise and a stream authorises through `stream.permission`, so neither may declare it.
 */
function defineAccess(
  auth: RouteAuth,
  isStream: boolean,
  access: unknown,
): RouteAccessDefinition | undefined {
  if (auth !== 'authenticated' || isStream) {
    if (access !== undefined) {
      throw new TypeError(
        'defineRoute: access is declared only on an authenticated route that is not a stream; a stream declares stream.permission',
      );
    }
    return undefined;
  }
  if (!isRecord(access) || !isPermissionDefinition(access.permission)) {
    throw new TypeError(
      'defineRoute: an authenticated route declares access { permission, resource?, allowUnregistered? } with a definePermission permission (ADR-0011 S5)',
    );
  }
  if (access.resource !== undefined && typeof access.resource !== 'function') {
    throw new TypeError('defineRoute: access.resource must be a function when given');
  }
  if (access.allowUnregistered !== undefined && typeof access.allowUnregistered !== 'boolean') {
    throw new TypeError('defineRoute: access.allowUnregistered must be a boolean when given');
  }
  if (access.organization !== undefined && typeof access.organization !== 'function') {
    throw new TypeError('defineRoute: access.organization must be a function when given');
  }
  if (
    access.recentAuthentication !== undefined &&
    typeof access.recentAuthentication !== 'boolean'
  ) {
    throw new TypeError('defineRoute: access.recentAuthentication must be a boolean when given');
  }
  if (
    access.recentAuthenticationWhen !== undefined &&
    (typeof access.recentAuthenticationWhen !== 'function' || access.recentAuthentication === true)
  ) {
    throw new TypeError(
      'defineRoute: access.recentAuthenticationWhen must be a function, on a route that does not declare recentAuthentication',
    );
  }
  if (access.requiredFactors !== undefined && access.requiredFactors !== 'multi') {
    throw new TypeError("defineRoute: access.requiredFactors must be 'multi' when given");
  }
  if (access.sessionAge !== undefined && !isSessionAgeRule(access.sessionAge)) {
    throw new TypeError(
      "defineRoute: access.sessionAge must be 'staff' or 'technician' when given",
    );
  }
  return Object.freeze({
    permission: access.permission,
    resource: access.resource as RouteAccessDefinition['resource'],
    allowUnregistered: access.allowUnregistered === true,
    organization: access.organization as RouteAccessDefinition['organization'],
    recentAuthentication: access.recentAuthentication === true,
    recentAuthenticationWhen:
      access.recentAuthenticationWhen as RouteAccessDefinition['recentAuthenticationWhen'],
    requiredFactors: access.requiredFactors,
    sessionAge: access.sessionAge,
  });
}

function isSessionAgeRule(value: unknown): value is SessionAgeRule {
  return typeof value === 'string' && Object.hasOwn(SESSION_AGE_RULES, value);
}

function isErrorDefinition(value: unknown): value is ErrorDefinition {
  return (
    isRecord(value) &&
    isErrorCode(value.code) &&
    typeof value.status === 'number' &&
    typeof value.category === 'string'
  );
}

/** The declared domain errors (FIX-ID-002 D13): `defineError` definitions with unique codes. */
function defineErrors(errors: unknown): readonly ErrorDefinition[] {
  if (errors === undefined) return EMPTY_ERRORS;
  if (!Array.isArray(errors) || !errors.every(isErrorDefinition)) {
    throw new TypeError('defineRoute: errors must be a list of defineError definitions when given');
  }
  const codes = errors.map((definition) => definition.code);
  if (new Set(codes).size !== codes.length) {
    throw new TypeError('defineRoute: errors must not declare a code twice');
  }
  return Object.freeze([...errors]);
}

const EMPTY_ERRORS: readonly ErrorDefinition[] = Object.freeze([]);

/**
 * The rate-limit rules of `defineRoute` (FIX-SEC-002, decision D12): a bucket only on an
 * authenticated route, because the count is keyed by the verified identity and an anonymous or
 * webhook caller has none the API may trust (no client address is trusted, OD-07); never on a stream
 * (it holds one connection, not a request rate) or a probe (the platform must always reach it).
 */
function defineRateLimit(
  auth: RouteAuth,
  isStream: boolean,
  isProbe: boolean,
  rateLimit: unknown,
): RouteRateLimit | undefined {
  if (rateLimit === undefined) return undefined;
  if (!isRecord(rateLimit) || !isRateLimitBucket(rateLimit.bucket)) {
    throw new TypeError(
      'defineRoute: rateLimit must be { bucket } with a lower-case bucket name (letters, digits, "_", "." or "-", at most 128 characters)',
    );
  }
  if (auth !== 'authenticated' || isStream || isProbe) {
    throw new TypeError(
      'defineRoute: rateLimit is allowed only on an authenticated route that is neither a stream nor a probe; the count is keyed by the verified identity',
    );
  }
  return Object.freeze({ bucket: rateLimit.bucket });
}

function isRateLimitBucket(value: unknown): value is string {
  return typeof value === 'string' && RATE_LIMIT_BUCKET.test(value);
}

/** The `handle` of a stream route: the pipeline runs the stream and never calls it. */
const STREAM_HANDLE: RouteHandler = () =>
  Promise.reject(new Error('a stream route has no handler; the pipeline runs the stream'));

function isStatusNotifier(value: unknown): value is StatusNotifier {
  return (
    isRecord(value) && typeof value.publish === 'function' && typeof value.subscribe === 'function'
  );
}

function isRouteStream(value: unknown): value is RouteStream {
  return (
    isRecord(value) &&
    isPermissionDefinition(value.permission) &&
    typeof value.resource === 'function' &&
    isStatusNotifier(value.notifier)
  );
}

/**
 * The stream rules of `defineRoute` (FIX-API-006, decision D2): an authenticated GET under `/api/v1`
 * ending in `/events` (API & Contract Specification section 21), with no body, idempotency or
 * version, a declared permission, a resource and a notifier.
 */
function defineStream(
  method: HttpMethod,
  path: string,
  auth: RouteAuth,
  bodyKind: RouteBody,
  idempotencyKind: RouteIdempotency,
  concurrencyKind: RouteConcurrency,
  stream: unknown,
): RouteStream | undefined {
  if (stream === undefined) return undefined;
  if (!isRouteStream(stream)) {
    throw new TypeError(
      'defineRoute: stream must be { permission, resource, notifier } with a definePermission permission',
    );
  }
  if (
    method !== 'GET' ||
    auth !== 'authenticated' ||
    bodyKind !== 'none' ||
    idempotencyKind !== 'none' ||
    concurrencyKind !== 'none' ||
    !isStreamPath(path)
  ) {
    throw new TypeError(
      `defineRoute: a stream route is an authenticated GET under ${API_PREFIX} ending in /events, with no body, idempotency or version`,
    );
  }
  // a JavaScript caller or an unsafe cast may pass anything
  const scope: unknown = stream.scope;
  if (scope !== undefined && scope !== 'resource' && scope !== 'platform') {
    throw new TypeError('defineRoute: stream.scope is "resource" or "platform" when given');
  }
  return Object.freeze({
    permission: stream.permission,
    resource: stream.resource,
    notifier: stream.notifier,
    ...(stream.scope === undefined ? {} : { scope: stream.scope }),
  });
}

function isStreamPath(path: string): boolean {
  return underPrefix(path, API_PREFIX) && path.endsWith('/events');
}

/**
 * The webhook rules of `defineRoute` (FIX-API-005, decision D3), so a webhook route without its
 * verification cannot be composed: a `signature` route is a POST with a `raw` body at exactly
 * `/webhooks/<namespace>/<provider>` with a verifier, neither idempotent nor versioned (the provider's
 * event id is its deduplication); every route under `/webhooks` is one, and `raw` is for them only.
 */
function defineWebhook(
  method: HttpMethod,
  path: string,
  auth: RouteAuth,
  bodyKind: RouteBody,
  idempotencyKind: RouteIdempotency,
  concurrencyKind: RouteConcurrency,
  webhook: unknown,
): RouteWebhookDefinition | undefined {
  const underWebhooks = underPrefix(path, WEBHOOKS_PREFIX);
  if (auth !== 'signature') {
    if (underWebhooks) {
      throw new TypeError(
        `defineRoute: a route under ${WEBHOOKS_PREFIX} is a provider webhook and must declare auth "signature"`,
      );
    }
    if (bodyKind === 'raw') {
      throw new TypeError('defineRoute: body "raw" is for a webhook (auth "signature") route only');
    }
    if (webhook !== undefined) {
      throw new TypeError('defineRoute: webhook is given only with auth "signature"');
    }
    return undefined;
  }
  if (
    method !== 'POST' ||
    bodyKind !== 'raw' ||
    idempotencyKind !== 'none' ||
    concurrencyKind !== 'none'
  ) {
    throw new TypeError(
      'defineRoute: a webhook (auth "signature") route is a POST with body "raw", neither idempotent nor versioned',
    );
  }
  if (!isRecord(webhook) || !isWebhookVerifier(webhook.verifier)) {
    throw new TypeError(
      'defineRoute: a webhook route needs webhook { namespace, provider, verifier } with a WebhookVerifier',
    );
  }
  const namespace = webhook.namespace as WebhookNamespace;
  const provider = webhook.provider as string;
  const expected = webhookPath(namespace, provider); // TypeError for an unknown namespace or a bad label
  if (path !== expected) {
    throw new TypeError(
      `defineRoute: the webhook route of ${namespace}/${provider} has the path ${expected}`,
    );
  }
  return Object.freeze({
    namespace,
    provider,
    verifier: webhook.verifier,
    source: webhookSource(namespace, provider),
  });
}

export type RouteMatch =
  | {
      readonly kind: 'matched';
      readonly route: RouteDefinition;
      readonly params: Readonly<Record<string, string>>;
    }
  | {
      readonly kind: 'method-not-allowed';
      readonly allowed: readonly HttpMethod[];
      /** The pattern of the most specific route the path matched, for the log line. */
      readonly pattern: string;
    }
  | { readonly kind: 'not-found' };

export interface Router {
  readonly routes: readonly RouteDefinition[];
  /** Matches a request method and path (no query string). Never throws. */
  match(method: string, path: string): RouteMatch;
  /**
   * The path with every segment that is not a literal of some declared route replaced by `*`, so an
   * unmatched request can be logged by its shape and never by the identifiers or tokens it carried.
   * An unroutable path (not absolute, empty segment, too long) is `(unroutable)`.
   */
  shape(path: string): string;
}

interface CompiledRoute {
  readonly route: RouteDefinition;
  readonly segments: readonly Segment[];
}

const UNROUTABLE = '(unroutable)';

/** `/a/b/` and `/a/b` are the same resource; `//` and an over-long path match nothing. */
function requestSegments(path: string): string[] | null {
  if (!path.startsWith('/') || path.length > MAX_PATH_LENGTH) return null;
  if (path === '/') return [];
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path;
  const segments = trimmed.slice(1).split('/');
  return segments.some((segment) => segment === '') ? null : segments;
}

function matchSegments(
  compiled: CompiledRoute,
  segments: readonly string[],
): Readonly<Record<string, string>> | null {
  if (compiled.segments.length !== segments.length) return null;
  const params: Record<string, string> = {};
  for (const [index, segment] of compiled.segments.entries()) {
    const actual = segments[index] ?? '';
    if (segment.kind === 'literal') {
      if (segment.value !== actual) return null;
      continue;
    }
    try {
      params[segment.name] = decodeURIComponent(actual);
    } catch {
      return null; // malformed percent-encoding matches no route
    }
  }
  return Object.freeze(params);
}

/** A composed webhook: a verifier and the source its namespace and provider resolve to. */
function isWebhookDefinition(value: unknown): boolean {
  if (!isRecord(value) || !isWebhookVerifier(value.verifier)) return false;
  try {
    return (
      value.source === webhookSource(value.namespace as WebhookNamespace, value.provider as string)
    );
  } catch {
    return false;
  }
}

/** Runtime guard for a JavaScript caller or an unsafe cast; a TypeScript caller is checked by the type. */
function isRouteDefinition(value: unknown): value is RouteDefinition {
  return (
    isRecord(value) &&
    isHttpMethod(value.method) &&
    typeof value.path === 'string' &&
    typeof value.operationId === 'string' &&
    (value.auth === 'anonymous' || value.auth === 'authenticated' || value.auth === 'signature') &&
    (value.body === 'none' || value.body === 'json' || value.body === 'raw') &&
    // the webhook rules of defineRoute, again, for a route that did not come from it (D3)
    (value.auth === 'signature') === underPrefix(value.path, WEBHOOKS_PREFIX) &&
    (value.auth === 'signature') === (value.body === 'raw') &&
    (value.auth !== 'signature' ||
      (value.method === 'POST' && isWebhookDefinition(value.webhook))) &&
    // the stream rules of defineRoute, again (FIX-API-006 D2)
    (value.stream === undefined ||
      (isRouteStream(value.stream) &&
        value.method === 'GET' &&
        value.auth === 'authenticated' &&
        value.body === 'none' &&
        value.idempotency === 'none' &&
        value.concurrency === 'none' &&
        isStreamPath(value.path))) &&
    typeof value.probe === 'boolean' &&
    // the rate-limit rules of defineRoute, again (FIX-SEC-002 D12)
    (value.rateLimit === undefined ||
      (isRecord(value.rateLimit) &&
        isRateLimitBucket(value.rateLimit.bucket) &&
        value.auth === 'authenticated' &&
        value.stream === undefined &&
        !value.probe)) &&
    (value.idempotency === 'none' ||
      value.idempotency === 'required' ||
      value.idempotency === 'exclusive') &&
    // the body rules of defineRoute, again (FIX-DIAG-013)
    (value.beforeBody === undefined ||
      (typeof value.beforeBody === 'function' &&
        value.idempotency === 'exclusive' &&
        value.body === 'json')) &&
    (value.bodyLimitBytes === undefined ||
      (Number.isSafeInteger(value.bodyLimitBytes) &&
        Number(value.bodyLimitBytes) > 0 &&
        value.beforeBody !== undefined)) &&
    (value.admission === undefined ||
      (typeof value.admission === 'function' && value.idempotency === 'exclusive')) &&
    (value.outsideCallTimeoutMs === undefined ||
      (Number.isSafeInteger(value.outsideCallTimeoutMs) &&
        Number(value.outsideCallTimeoutMs) > 0 &&
        value.idempotency === 'exclusive')) &&
    (value.concurrency === 'none' || value.concurrency === 'expected-version') &&
    // the access rules of defineRoute, again (ADR-0011 S5)
    (value.access === undefined) ===
      (value.auth !== 'authenticated' || value.stream !== undefined) &&
    (value.access === undefined ||
      (isRecord(value.access) &&
        isPermissionDefinition(value.access.permission) &&
        (value.access.resource === undefined || typeof value.access.resource === 'function') &&
        typeof value.access.allowUnregistered === 'boolean' &&
        (value.access.organization === undefined ||
          typeof value.access.organization === 'function') &&
        typeof value.access.recentAuthentication === 'boolean' &&
        (value.access.recentAuthenticationWhen === undefined ||
          typeof value.access.recentAuthenticationWhen === 'function') &&
        (value.access.requiredFactors === undefined || value.access.requiredFactors === 'multi') &&
        (value.access.sessionAge === undefined || isSessionAgeRule(value.access.sessionAge)))) &&
    Array.isArray(value.errors) &&
    typeof value.handle === 'function'
  );
}

/** The pattern with every parameter name erased, so two routes differing only in a name are the same path. */
function shapeOf(segments: readonly Segment[]): string {
  return segments.map((s) => (s.kind === 'literal' ? s.value : ':')).join('/');
}

/**
 * Orders candidates so that, position by position, a literal segment is tried before a parameter:
 * `/users/me` answers before `/users/:id` whatever the registration order, so a routing outcome never
 * depends on how a module listed its routes. Routes of equal specificity keep their order.
 */
function compareSpecificity(left: CompiledRoute, right: CompiledRoute): number {
  const length = Math.min(left.segments.length, right.segments.length);
  for (let index = 0; index < length; index += 1) {
    const a = left.segments[index]?.kind;
    const b = right.segments[index]?.kind;
    if (a !== b) return a === 'literal' ? -1 : 1;
  }
  return left.segments.length - right.segments.length;
}

/**
 * Composes routes into one matcher. Two routes with the same `operationId`, or the same method and
 * path shape, are a programming error and refused here, before the server exists. Matching tries
 * the most specific pattern first (`compareSpecificity`); `routes` keeps the declaration order.
 */
export function createRouter(routes: readonly RouteDefinition[]): Router {
  if (!Array.isArray(routes)) throw new TypeError('createRouter: routes must be an array');
  const compiled: CompiledRoute[] = [];
  const operationIds = new Set<string>();
  const shapes = new Set<string>();
  const literals = new Set<string>();
  for (const candidate of routes as readonly unknown[]) {
    if (!isRouteDefinition(candidate)) {
      throw new TypeError('createRouter: every route must come from defineRoute');
    }
    const route = candidate;
    const segments = parsePattern(route.path);
    if (operationIds.has(route.operationId)) {
      throw new TypeError(`createRouter: operationId "${route.operationId}" is declared twice`);
    }
    const shape = `${route.method} ${shapeOf(segments)}`;
    if (shapes.has(shape)) {
      throw new TypeError(`createRouter: ${route.method} ${route.path} is declared twice`);
    }
    operationIds.add(route.operationId);
    shapes.add(shape);
    for (const segment of segments) if (segment.kind === 'literal') literals.add(segment.value);
    compiled.push({ route, segments });
  }
  const frozen = Object.freeze(compiled.map((c) => c.route));
  compiled.sort(compareSpecificity); // a stable sort: equal specificity keeps the declaration order
  return Object.freeze({
    routes: frozen,
    match(method: string, path: string): RouteMatch {
      const segments = requestSegments(path);
      if (segments === null) return { kind: 'not-found' };
      const allowed = new Set<HttpMethod>();
      let pattern: string | undefined;
      for (const candidate of compiled) {
        const params = matchSegments(candidate, segments);
        if (params === null) continue;
        if (candidate.route.method === method) {
          return { kind: 'matched', route: candidate.route, params };
        }
        allowed.add(candidate.route.method);
        pattern ??= candidate.route.path;
      }
      if (allowed.size === 0 || pattern === undefined) return { kind: 'not-found' };
      return {
        kind: 'method-not-allowed',
        allowed: Object.freeze(HTTP_METHODS.filter((m) => allowed.has(m))),
        pattern,
      };
    },
    shape(path: string): string {
      const segments = requestSegments(path);
      if (segments === null) return UNROUTABLE;
      if (segments.length === 0) return '/';
      return `/${segments.map((segment) => (literals.has(segment) ? segment : '*')).join('/')}`;
    },
  });
}
