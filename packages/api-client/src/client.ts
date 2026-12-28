import { type OperationId, OPERATIONS } from './generated/operations.js';
import type { OperationTypes } from './generated/types.js';
import type { ApiFailure } from './failure.js';
import { type IdGenerator, isUuid, randomId } from './ids.js';
import { type StatusStream, type StatusStreamEvent, openStream } from './stream.js';

/**
 * `createApiClient` (FIX-HO-001 D2, frozen for FIX-HO-002 and FIX-HO-003): one typed `call` over
 * the generated operation table. Paths, methods, bodies and response types all come from
 * `contracts/api/openapi.yaml` through the generator; nothing here names an endpoint.
 *
 * Every request carries a fresh `x-request-id`, the action's `x-correlation-id`, the three
 * `x-fixora-client*` headers, the credential when the session has one and the `Idempotency-Key` an
 * idempotent operation requires. The package never logs, and no header value leaves this module
 * except on the request itself.
 */

/** The client identity the API logs (`x-fixora-client`, `-client-version`, `-build-id`). */
export interface ClientIdentity {
  readonly app: string;
  readonly version: string;
  readonly buildId: string;
}

/**
 * The session's credential for the next request, or `undefined` when signed out. The transport
 * seam of ADR-0013 (Accepted 2026-11-03): today the value travels as `Authorization: Bearer`.
 */
export type CredentialSource = () => Promise<string | undefined> | string | undefined;

export interface ApiClientOptions {
  /** The API origin, `https://...` (or `http://` loopback in development), no trailing path. */
  readonly baseUrl: string;
  readonly client: ClientIdentity;
  readonly credential: CredentialSource;
  readonly fetch?: typeof globalThis.fetch;
  readonly generateId?: IdGenerator;
  /**
   * The client-side deadline of one request, from sending it to the last byte of its answer's body;
   * 15 seconds by default.
   */
  readonly timeoutMs?: number;
  /**
   * Whether the browser attaches its cookies (FIX-SEC-005; ADR-0013 option C): `omit` by default, so
   * the API never receives a cookie. `same-origin` only for a staff application whose base URL is its
   * own origin, where the application's server holds the session and adds the bearer.
   */
  readonly credentials?: 'omit' | 'same-origin';
}

type Types<Id extends OperationId> = OperationTypes[Id];

type ParamsField<P> = [P] extends [undefined]
  ? { readonly params?: undefined }
  : { readonly params: P };
// a query whose every parameter is optional may be left out (FIX-ENG-008 Part B: an optional
// parameter added to an operation breaks no caller)
type QueryField<Q> = [Q] extends [undefined]
  ? { readonly query?: undefined }
  : Partial<Q> extends Q
    ? { readonly query?: Q }
    : { readonly query: Q };
type BodyField<B> = [B] extends [undefined] ? { readonly body?: undefined } : { readonly body: B };
type KeyField<Id extends OperationId> = (typeof OPERATIONS)[Id]['idempotent'] extends true
  ? { readonly idempotencyKey: string }
  : { readonly idempotencyKey?: undefined };

/** What one call takes: path parameters and body as the contract types them, and the action's ids. */
export type CallInput<Id extends OperationId> = ParamsField<Types<Id>['params']> &
  QueryField<Types<Id>['query']> &
  BodyField<Types<Id>['body']> &
  KeyField<Id> & {
    /** The action's correlation id; a fresh one when omitted. */
    readonly correlationId?: string;
    readonly signal?: AbortSignal;
  };

export interface ApiSuccess<Data> {
  readonly ok: true;
  readonly status: number;
  readonly data: Data;
  /** `idempotency-replayed: true`: a stored result of an earlier attempt with the same key. */
  readonly replayed: boolean;
  readonly requestId?: string;
  readonly correlationId: string;
}

export interface ApiError {
  readonly ok: false;
  readonly failure: ApiFailure;
}

export type ApiResult<Data> = ApiSuccess<Data> | ApiError;

export interface ApiClient {
  call<Id extends OperationId>(
    operation: Id,
    input: CallInput<Id>,
  ): Promise<ApiResult<Types<Id>['data']>>;
}

/** The operations the contract marks `x-fixora-stream: sse`. */
export type StreamOperationId = {
  [Id in OperationId]: (typeof OPERATIONS)[Id]['stream'] extends true ? Id : never;
}[OperationId];

/** What opening a stream takes: its path parameters and the listener of its events. */
export type StreamInput<Id extends StreamOperationId> = ParamsField<Types<Id>['params']> & {
  readonly onEvent: (event: StatusStreamEvent) => void;
  /** The correlation id of the connection; a fresh one when omitted. */
  readonly correlationId?: string;
  readonly signal?: AbortSignal;
};

/**
 * The client `createApiClient` builds: `call`, and `openStatusStream` for the contract's stream
 * operations (FIX-OPSW-014 D-5). A test double that has only `call` is still an `ApiClient`;
 * `canOpenStreams` tells the two apart.
 */
export interface StreamingApiClient extends ApiClient {
  openStatusStream<Id extends StreamOperationId>(
    operation: Id,
    input: StreamInput<Id>,
  ): StatusStream;
}

export function canOpenStreams(client: ApiClient): client is StreamingApiClient {
  return typeof (client as Partial<StreamingApiClient>).openStatusStream === 'function';
}

const DEFAULT_TIMEOUT_MS = 15_000;
const TOKEN = /^[A-Za-z0-9._~+/=-]+$/;
const SAFE_HEADER = /^[A-Za-z0-9._:+/-]{1,128}$/;

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function expandPath(template: string, names: readonly string[], params: unknown): string {
  let path = template;
  for (const name of names) {
    const value = isRecordValue(params) ? params[name] : undefined;
    if (typeof value !== 'string' || value === '') {
      throw new TypeError(`api-client: path parameter ${name} must be a non-empty string`);
    }
    path = path.replace(`{${name}}`, encodeURIComponent(value));
  }
  return path;
}

function queryString(names: readonly string[], query: unknown): string {
  if (names.length === 0 || !isRecordValue(query)) return '';
  const search = new URLSearchParams();
  for (const name of names) {
    const value = query[name];
    if (value === undefined) continue;
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      throw new TypeError(`api-client: query parameter ${name} must be a scalar`);
    }
    search.set(name, String(value));
  }
  const text = search.toString();
  return text === '' ? '' : `?${text}`;
}

function retryAfterMs(header: string | null): number | undefined {
  if (header === null) return undefined;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : undefined;
}

/**
 * The answer's body, or a rejection as soon as `signal` aborts: a body that does not follow the
 * request's signal (or never ends) is still given up.
 */
function readBody(response: Response, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const giveUp = (): void => {
      reject(new Error('api-client: the request ended before its body'));
    };
    if (signal.aborted) {
      giveUp();
      return;
    }
    signal.addEventListener('abort', giveUp, { once: true });
    response.text().then(resolve, reject);
  });
}

function checkOptions(options: ApiClientOptions): URL {
  let base: URL;
  try {
    base = new URL(options.baseUrl);
  } catch {
    throw new TypeError('api-client: baseUrl must be an absolute URL');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && loopback)) {
    throw new TypeError('api-client: baseUrl must be https (http only on loopback)');
  }
  if (options.credentials !== undefined && !['omit', 'same-origin'].includes(options.credentials)) {
    throw new TypeError('api-client: credentials must be omit or same-origin');
  }
  for (const value of [options.client.app, options.client.version, options.client.buildId]) {
    if (!SAFE_HEADER.test(value)) {
      throw new TypeError('api-client: client identity values must be short header-safe tokens');
    }
  }
  return base;
}

export function createApiClient(options: ApiClientOptions): StreamingApiClient {
  const base = checkOptions(options);
  const origin = base.origin;
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const generateId = options.generateId ?? randomId;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function send<Id extends OperationId>(
    operation: Id,
    input: CallInput<Id>,
  ): Promise<ApiResult<Types<Id>['data']>> {
    const descriptor = OPERATIONS[operation];
    // widened: the table may hold no stream operation at all
    if ((descriptor as { readonly stream: boolean }).stream) {
      throw new TypeError(`api-client: ${operation} is a stream; open it with openStatusStream`);
    }
    const correlationId = input.correlationId ?? generateId();
    if (!isUuid(correlationId)) throw new TypeError('api-client: correlationId must be a uuid');
    const headers: Record<string, string> = {
      accept: 'application/json',
      'x-request-id': generateId(),
      'x-correlation-id': correlationId,
      'x-fixora-client': options.client.app,
      'x-fixora-client-version': options.client.version,
      'x-fixora-build-id': options.client.buildId,
    };
    if (descriptor.idempotent) {
      if (!isUuid(input.idempotencyKey)) {
        throw new TypeError(`api-client: ${operation} requires an idempotencyKey (a uuid)`);
      }
      headers['idempotency-key'] = input.idempotencyKey;
    }
    // a caller that has given up already sends nothing: no request, and no credential asked for
    const givenUp = (): boolean => input.signal?.aborted === true;
    const notSent: ApiError = {
      ok: false,
      failure: { kind: 'aborted', correlationId, notSent: true },
    };
    if (givenUp()) return notSent;
    if (descriptor.security.length > 0) {
      const credential = await options.credential();
      if (givenUp()) return notSent;
      if (credential !== undefined) {
        if (!TOKEN.test(credential))
          throw new TypeError('api-client: the credential is not a bearer token');
        headers.authorization = `Bearer ${credential}`;
      }
    }
    let body: string | undefined;
    if (input.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(input.body);
    }
    const url = `${origin}${expandPath(descriptor.path, descriptor.pathParams, input.params)}${queryString(descriptor.queryParams, input.query)}`;
    const controller = new AbortController();
    const deadline = { passed: false };
    const timer = setTimeout(() => {
      deadline.passed = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = (): void => {
      controller.abort();
    };
    input.signal?.addEventListener('abort', onAbort, { once: true });
    // the end of a request without a whole answer; for a write its result is unknown
    const unanswered = (): ApiError => {
      const kind = deadline.passed
        ? 'timeout'
        : input.signal?.aborted === true
          ? 'aborted'
          : 'network';
      return { ok: false, failure: { kind, correlationId } };
    };
    let response: Response;
    let text: string;
    // the deadline and the caller's signal hold until the body is read, not only until the headers: a
    // body that stalls or breaks off is no answer, whatever its status said
    try {
      response = await doFetch(url, {
        method: descriptor.method,
        headers,
        ...(body === undefined ? {} : { body }),
        signal: controller.signal,
        credentials: options.credentials ?? 'omit',
        cache: 'no-store',
        redirect: 'error',
      });
      text = await readBody(response, controller.signal);
    } catch {
      return unanswered();
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onAbort);
    }
    const requestId = response.headers.get('x-request-id') ?? undefined;
    // AC-02: the correlation id the API echoed (it keeps a client uuid); the sent one if none came back
    const echoed = response.headers.get('x-correlation-id');
    const answeredCorrelation = echoed !== null && isUuid(echoed) ? echoed : correlationId;
    let parsed: unknown;
    try {
      parsed = text === '' ? undefined : JSON.parse(text);
    } catch {
      return { ok: false, failure: { kind: 'malformed', status: response.status, correlationId } };
    }
    const success = (descriptor.successStatuses as readonly number[]).includes(response.status);
    // widened: every operation of today's contract is enveloped, the table may later hold one that is not
    const envelope = (descriptor as { readonly envelope: boolean }).envelope;
    if (success) {
      if (envelope && !(isRecordValue(parsed) && 'data' in parsed)) {
        return {
          ok: false,
          failure: { kind: 'malformed', status: response.status, correlationId },
        };
      }
      const data = (envelope && isRecordValue(parsed) ? parsed.data : parsed) as Types<Id>['data'];
      return {
        ok: true,
        status: response.status,
        data,
        replayed: response.headers.get('idempotency-replayed') === 'true',
        ...(requestId === undefined ? {} : { requestId }),
        correlationId: answeredCorrelation,
      };
    }
    const error = isRecordValue(parsed) && isRecordValue(parsed.error) ? parsed.error : undefined;
    if (error === undefined || typeof error.code !== 'string') {
      return { ok: false, failure: { kind: 'malformed', status: response.status, correlationId } };
    }
    const wait = retryAfterMs(response.headers.get('retry-after'));
    return {
      ok: false,
      failure: {
        kind: 'api',
        status: response.status,
        code: error.code,
        message: typeof error.message === 'string' ? error.message : '',
        retryable: error.retryable === true,
        details: isRecordValue(error.details) ? error.details : {},
        ...(wait === undefined ? {} : { retryAfterMs: wait }),
        ...(requestId === undefined ? {} : { requestId }),
        correlationId: answeredCorrelation,
      },
    };
  }

  async function call<Id extends OperationId>(
    operation: Id,
    input: CallInput<Id>,
  ): Promise<ApiResult<Types<Id>['data']>> {
    const result = await send(operation, input);
    // widened: only the operations the contract marks have the field
    const once =
      (OPERATIONS[operation] as { readonly singleAttempt?: true }).singleAttempt === true;
    return result.ok || !once
      ? result
      : { ok: false, failure: { ...result.failure, singleAttempt: true } };
  }

  function openStatusStream<Id extends StreamOperationId>(
    operation: Id,
    input: StreamInput<Id>,
  ): StatusStream {
    const descriptor: {
      readonly stream: boolean;
      readonly path: string;
      readonly pathParams: readonly string[];
      readonly security: readonly string[];
    } = OPERATIONS[operation];
    if (!descriptor.stream) throw new TypeError(`api-client: ${operation} is not a stream`);
    if (typeof input.onEvent !== 'function') {
      throw new TypeError('api-client: openStatusStream needs onEvent');
    }
    const correlationId = input.correlationId ?? generateId();
    if (!isUuid(correlationId)) throw new TypeError('api-client: correlationId must be a uuid');
    const url = `${origin}${expandPath(descriptor.path, descriptor.pathParams, input.params)}`;
    return openStream({
      fetch: doFetch,
      url,
      credentials: options.credentials ?? 'omit',
      onEvent: input.onEvent,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      // the credential as a header, never in the URL (FIX-API-006 D8)
      headers: async () => {
        const headers: Record<string, string> = {
          accept: 'text/event-stream',
          'x-request-id': generateId(),
          'x-correlation-id': correlationId,
          'x-fixora-client': options.client.app,
          'x-fixora-client-version': options.client.version,
          'x-fixora-build-id': options.client.buildId,
        };
        if (descriptor.security.length > 0) {
          const credential = await options.credential();
          if (credential !== undefined) {
            if (!TOKEN.test(credential))
              throw new TypeError('api-client: the credential is not a bearer token');
            headers.authorization = `Bearer ${credential}`;
          }
        }
        return headers;
      },
    });
  }

  return Object.freeze({ call, openStatusStream });
}
