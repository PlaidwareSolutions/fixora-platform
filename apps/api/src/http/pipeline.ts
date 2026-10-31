import type { IncomingMessage, ServerResponse } from 'node:http';

import type { AuthenticationProvider, Authorizer, Principal } from '@fixora/platform-auth';
import { AppError, isAppError } from '@fixora/platform-errors';
import { type Logger, type RequestContext, runWithContext } from '@fixora/platform-observability';

import { authenticateRequest } from './authentication.js';
import { readJsonBody } from './body.js';
import { readClientHeaders } from './client-headers.js';
import { API_METHOD_NOT_ALLOWED, API_REQUEST_TIMEOUT, API_ROUTE_NOT_FOUND } from './errors.js';
import { type HeaderGetter, headerGetter } from './headers.js';
import { type EstablishedRequestContext, establishRequestContext } from './identifiers.js';
import { logRequest } from './request-log.js';
import { writeFailure, writeSuccess } from './respond.js';
import type { ApiRequest, RouteDefinition, Router } from './router.js';

export interface PipelineSettings {
  readonly bodyLimitBytes: number;
  readonly requestTimeoutMs: number;
}

export interface PipelineDependencies {
  readonly router: Router;
  readonly logger: Logger;
  /** The one authentication provider the bootstrap composed. */
  readonly provider: AuthenticationProvider;
  /** The one authoriser the bootstrap composed; handed to every handler. */
  readonly authorizer: Authorizer;
  readonly settings: PipelineSettings;
  /** Produces request and correlation identifiers; `randomUUID` by default. Injected for deterministic tests. */
  readonly generateId?: () => string;
  /** A monotonic clock in milliseconds; `performance.now` by default. Injected for deterministic tests. */
  readonly now?: () => number;
}

export type RequestListener = (request: IncomingMessage, response: ServerResponse) => void;

/** The path of the request without its query string; a request line that is not a path matches nothing. */
function parseRequestUrl(raw: string | undefined): URL {
  try {
    return new URL(raw ?? '/', 'http://fixora.invalid');
  } catch {
    return new URL('/', 'http://fixora.invalid');
  }
}

/** The abort reason as an error: the pipeline aborts with `API_REQUEST_TIMEOUT`; anything else is normalised. */
function deadlineReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new AppError(API_REQUEST_TIMEOUT);
}

/**
 * Settles with `work`, or rejects with the deadline's reason once `signal` aborts; a late outcome of
 * `work` is then discarded (its rejection handled), so a slow handler can neither answer twice nor
 * surface as an unhandled rejection.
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
        reject(error instanceof Error || isAppError(error) ? error : new Error(String(error)));
      },
    );
  });
}

function clientDisconnected(request: IncomingMessage, response: ServerResponse): boolean {
  return (
    (request.destroyed && !request.complete) || (response.destroyed && !response.writableFinished)
  );
}

/**
 * The request pipeline of FIX-API-001 (decision D3), composed once per process and run for every
 * request: identifiers and context, client headers, routing, authentication, body, handler under the
 * deadline, the envelope, one log line. Every failure is translated through `toErrorResponse`; the
 * listener itself never throws and never rejects.
 */
export function createRequestListener(deps: PipelineDependencies): RequestListener {
  const { router, logger, provider, authorizer, settings } = deps;
  const now = deps.now ?? ((): number => performance.now());

  async function serve(
    request: IncomingMessage,
    response: ServerResponse,
    header: HeaderGetter,
    established: EstablishedRequestContext,
    startedAt: number,
  ): Promise<void> {
    const { context, replaced } = established;
    if (replaced.length > 0) {
      logger.debug('request identifiers replaced', { replaced: [...replaced] }); // names only, never the refused value
    }
    const client = readClientHeaders(header);
    const url = parseRequestUrl(request.url);
    const method = request.method ?? '';
    const controller = new AbortController();
    const deadline = setTimeout(() => {
      controller.abort(new AppError(API_REQUEST_TIMEOUT));
    }, settings.requestTimeoutMs);
    let route: RouteDefinition | undefined;
    let principal: Principal | undefined;
    let status: number;
    let failure: AppError | undefined;
    try {
      const match = router.match(method, url.pathname);
      if (match.kind === 'not-found') throw new AppError(API_ROUTE_NOT_FOUND);
      if (match.kind === 'method-not-allowed') {
        throw new AppError(API_METHOD_NOT_ALLOWED, { details: { allowed: [...match.allowed] } });
      }
      route = match.route;
      principal = await underDeadline(
        authenticateRequest(header('authorization'), route.auth, provider),
        controller.signal,
      );
      const body: unknown =
        route.body === 'json'
          ? await underDeadline(readJsonBody(request, settings.bodyLimitBytes), controller.signal)
          : undefined;
      const apiRequest: ApiRequest = Object.freeze({
        method: route.method,
        path: url.pathname,
        params: match.params,
        query: url.searchParams,
        header,
        context,
        principal,
        authorizer,
        body,
        signal: controller.signal,
      });
      const result = await underDeadline(route.handle(apiRequest), controller.signal);
      status = writeSuccess(response, context, result);
    } catch (thrown) {
      const translated = writeFailure(response, context, thrown);
      status = translated.status;
      failure = translated.error;
    } finally {
      clearTimeout(deadline);
    }
    logRequest(logger, {
      method,
      route,
      path: url.pathname,
      status,
      durationMs: Math.max(0, Math.round(now() - startedAt)),
      principal,
      client,
      error: failure,
      clientDisconnected: clientDisconnected(request, response),
    });
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const startedAt = now();
    const header = headerGetter(request.headers);
    try {
      const established = establishRequestContext(header, deps.generateId);
      await runWithContext(established.context, () =>
        serve(request, response, header, established, startedAt),
      );
    } catch (thrown) {
      // Only a programming error reaches here (an identifier generator or a writer that broke); the
      // client still gets the standard unexpected failure, with freshly generated identifiers if needed.
      const context: RequestContext = establishRequestContext(() => undefined).context;
      const translated = writeFailure(response, context, thrown);
      logger.error('api request pipeline failed', {
        method: request.method ?? '',
        status: translated.status,
        error_code: translated.error.code,
      });
    }
  }

  return (request, response) => {
    handle(request, response).catch(() => {
      response.destroy();
    });
  };
}
