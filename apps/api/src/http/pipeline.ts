import type { IncomingMessage, ServerResponse } from 'node:http';

import {
  ANONYMOUS,
  type AuthenticationProvider,
  type Authorizer,
  type Principal,
  authorize,
} from '@fixora/platform-auth';
import { type Database, readExpectedVersion } from '@fixora/platform-database';
import { AppError, toAppError } from '@fixora/platform-errors';
import {
  IDEMPOTENCY_KEY_HEADER,
  type IdempotentResult,
  requestFingerprint,
  receiveOnce,
  requireIdempotencyKey,
  runIdempotent,
} from '@fixora/platform-idempotency';
import {
  CORRELATION_HEADERS,
  type Logger,
  NOOP_TELEMETRY,
  type Telemetry,
  runWithContext,
} from '@fixora/platform-observability';
import { readStreamResource } from '@fixora/platform-realtime';
import { bodyFingerprint, readVerifiedWebhook } from '@fixora/platform-webhooks';
import type { JsonValue } from '@fixora/shared-types';

import { authenticateRequest } from './authentication.js';
import { ClientDisconnected, readJsonBody, readRawBody } from './body.js';
import { readClientHeaders } from './client-headers.js';
import {
  API_METHOD_NOT_ALLOWED,
  API_REQUEST_TIMEOUT,
  API_ROUTE_NOT_FOUND,
  API_STREAM_CAPACITY,
} from './errors.js';
import { type HeaderGetter, headerGetter } from './headers.js';
import { type EstablishedRequestContext, establishRequestContext } from './identifiers.js';
import { type WebhookLogOutcome, logRequest } from './request-log.js';
import { HTTP_SERVER_DURATION, HTTP_SERVER_REQUESTS, requestLabels } from './telemetry.js';
import { writeFailure, writeSuccess } from './respond.js';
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
}

export interface PipelineDependencies {
  readonly router: Router;
  readonly logger: Logger;
  /** The one authentication provider the bootstrap composed. */
  readonly provider: AuthenticationProvider;
  /** The one authoriser the bootstrap composed; handed to every handler. */
  readonly authorizer: Authorizer;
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
}

export interface RequestListener {
  (request: IncomingMessage, response: ServerResponse): void;
  /** Ends every open status stream (FIX-API-006 D6), so a shutdown converges without waiting for them. */
  closeStreams(): void;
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

/** A stored result as the success writer takes it: the same status and data as the first answer. */
function asResponse(result: IdempotentResult): ApiResponse {
  if (result.status === 204) return { status: 204 };
  // `data` may be absent, exactly as it was in the first answer; the writer then omits it again.
  return { status: result.status as 200 | 201 | 202, data: result.data as JsonValue };
}

/**
 * `HEAD` is answered by the `GET` route of the same path (RFC 9110 section 9.3.2): the handler runs
 * and Node sends the headers without the body. Every other method is matched as sent; `OPTIONS` has
 * no route until the requirement that owns cross-origin policy declares its answer (CORS is unowned).
 */
function routingMethod(method: string): string {
  return method === 'HEAD' ? 'GET' : method;
}

/**
 * The request pipeline of FIX-API-001 (decision D3), composed once per process and run for every
 * request: identifiers and context, client headers, routing, authentication, body, handler under the
 * deadline, the envelope, one log line. Every failure is translated through `toErrorResponse`; the
 * listener itself never throws and never rejects.
 */
export function createRequestListener(deps: PipelineDependencies): RequestListener {
  const { router, logger, provider, authorizer, settings } = deps;
  const { database } = deps;
  if (
    database === undefined &&
    router.routes.some((route) => route.idempotency === 'required' || route.auth === 'signature')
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
  const streams = new StreamRegistry();
  const telemetry = deps.telemetry ?? NOOP_TELEMETRY;
  const requests = telemetry.counter(HTTP_SERVER_REQUESTS);
  const durations = telemetry.histogram(HTTP_SERVER_DURATION);
  const now = deps.now ?? ((): number => performance.now());

  async function serve(
    request: IncomingMessage,
    response: ServerResponse,
    header: HeaderGetter,
    established: EstablishedRequestContext,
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
    const url = parseRequestTarget(request.url);
    const method = request.method ?? '';
    const controller = new AbortController();
    const deadline = setTimeout(() => {
      controller.abort(new AppError(API_REQUEST_TIMEOUT));
    }, settings.requestTimeoutMs);
    let route: RouteDefinition | undefined;
    let pattern: string | undefined;
    let principal: Principal | undefined;
    let status: number;
    let failure: AppError | undefined;
    let idempotency: 'applied' | 'replayed' | undefined;
    let webhookOutcome: WebhookLogOutcome | undefined;
    let streamOutcome: StreamEndReason | undefined;
    try {
      const match =
        url === null
          ? { kind: 'not-found' as const }
          : router.match(routingMethod(method), url.pathname);
      if (match.kind === 'not-found') throw new AppError(API_ROUTE_NOT_FOUND);
      if (match.kind === 'method-not-allowed') {
        pattern = match.pattern;
        throw new AppError(API_METHOD_NOT_ALLOWED, { details: { allowed: [...match.allowed] } });
      }
      route = match.route;
      if (route.stream !== undefined && method === 'HEAD') {
        // a stream is opened by GET only; a HEAD would authorise and then hold nothing open (D2)
        throw new AppError(API_METHOD_NOT_ALLOWED, { details: { allowed: ['GET'] } });
      }
      // A webhook is authenticated by its signature below: a provider's Authorization header is not a
      // Fixora credential, so no bearer authentication runs and the principal stays anonymous (D3).
      principal =
        route.auth === 'signature'
          ? ANONYMOUS
          : await underDeadline(
              authenticateRequest(header('authorization'), route.auth, provider),
              controller.signal,
            );
      const key =
        route.idempotency === 'required'
          ? requireIdempotencyKey(header(IDEMPOTENCY_KEY_HEADER))
          : undefined;
      const body: unknown =
        route.body === 'json'
          ? await underDeadline(
              readJsonBody(request, settings.bodyLimitBytes, controller.signal),
              controller.signal,
            )
          : undefined;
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
        params: match.params,
        query: url?.searchParams ?? new URLSearchParams(),
        header,
        context,
        principal,
        authorizer,
        body,
        signal: controller.signal,
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
      });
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
          authorize({ principal, permission: stream.permission, resource }, { authorizer }),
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
        const event = readVerifiedWebhook(
          await underDeadline(
            webhook.verifier.verify(Object.freeze({ rawBody, header }), {
              correlationId: context.correlation_id,
              cancellation: controller.signal,
            }),
            controller.signal,
          ),
        );
        const handle = route.handle;
        const receipt = { source: webhook.source, eventId: event.eventId, fingerprint };
        const outcome = await underDeadline(
          database.transaction((transaction) =>
            receiveOnce(transaction, receipt, () =>
              handle(Object.freeze({ ...apiRequest, webhook: event, transaction })),
            ),
          ),
          controller.signal,
        );
        // One acknowledgement for every accepted delivery, first or repeated, so a provider sees the
        // same answer whatever the timing; the handler's own result is not sent (D8, amended in review).
        const duplicate = outcome.outcome === 'duplicate';
        webhookOutcome = !duplicate
          ? 'accepted'
          : outcome.sameBody
            ? 'duplicate'
            : 'duplicate-differs';
        status = writeSuccess(response, context, {
          status: 202,
          data: { event_id: event.eventId, duplicate },
        });
      } else if (route.idempotency !== 'required') {
        const result = await underDeadline(route.handle(apiRequest), controller.signal);
        status = writeSuccess(response, context, result);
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
          params: match.params,
          query: [...apiRequest.query.entries()],
          body,
        });
        // The transaction outlives a deadline: a late success still commits and a retry replays it.
        const outcome = await underDeadline(
          database.transaction((transaction) =>
            runIdempotent(transaction, { operationId, key, actor, fingerprint }, async () =>
              asStored(await handle(Object.freeze({ ...apiRequest, transaction }))),
            ),
          ),
          controller.signal,
        );
        idempotency = outcome.outcome;
        status = writeSuccess(
          response,
          context,
          asResponse(outcome.result),
          outcome.outcome === 'replayed' ? { 'idempotency-replayed': 'true' } : {},
        );
      }
    } catch (thrown) {
      if (thrown instanceof ClientDisconnected) {
        disconnected = true;
        status = 0; // nothing can be written to a client that has gone
      } else {
        const translated = writeFailure(response, context, thrown);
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
      client,
      error: failure,
      clientDisconnected: disconnected && streamOutcome === undefined, // a stream's own end is its reason
      stream: streamOutcome,
      idempotency,
      webhook: webhookOutcome,
    });
    // FIX-OBS-002: the request instruments and, for an unexpected server failure, an error report;
    // telemetry never fails the request it observes
    try {
      const labels = requestLabels(route?.operationId, method, status);
      requests.add(1, labels);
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
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const startedAt = now();
    const header = headerGetter(request.headers);
    let established: EstablishedRequestContext | undefined;
    try {
      established = establishRequestContext(header, deps.generateId);
      const current = established;
      await runWithContext(current.context, () =>
        telemetry.span(
          'http.request',
          () => serve(request, response, header, current, startedAt),
          (serverFailure) => serverFailure, // a request answered 5xx is an error span
        ),
      );
    } catch (thrown) {
      // Only a programming error reaches here (an identifier generator or a response writer that
      // broke). The client still gets the standard unexpected failure under the request's own
      // identifiers when they were established, under fresh ones only when establishing them failed.
      const context = (established ?? establishRequestContext(() => undefined)).context;
      const translated = writeFailure(response, context, thrown);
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
  });
}
