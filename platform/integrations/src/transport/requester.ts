import type { LookupAddress } from 'node:dns';
import { Agent, request as httpsRequest } from 'node:https';
import type { ClientRequest, IncomingMessage } from 'node:http';
import type { TLSSocket } from 'node:tls';

import { readCappedBody } from './body.js';

/**
 * The HTTPS requester (FIX-ECO-006 plan D-6, D-7): one POST to an address the guard already checked.
 * One of the two modules of this package that may import a network built-in
 * (`ARCH_RAW_NETWORK_IMPORT`). It is not exported from the package entry: a deployable composes it
 * only through `createSystemTransport`, which runs the guard first, so no caller can reach an address
 * the guard has not checked.
 *
 * Fixed in code, with no option to change them: TLS verification (`rejectUnauthorized: true` and the
 * default server-identity check, so `NODE_TLS_REJECT_UNAUTHORIZED` changes nothing); the connection
 * goes to the pinned address whatever a resolver would answer now (the `lookup` below answers only
 * that address); an own agent per request with no proxy, so `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`
 * and `NODE_USE_ENV_PROXY` change nothing; no redirect is followed (`node:https` follows none); the
 * answer's body is read up to the cap; one deadline covers connect, send and answer.
 */

/** Where to connect: the original host name (for `Host` and the TLS server name) and the pinned address. */
export interface PinnedTarget {
  readonly hostname: string;
  readonly address: string;
  readonly family: 4 | 6;
  readonly port: number;
  readonly path: string;
}

export interface PinnedRequest {
  readonly target: PinnedTarget;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  /** The caller's cancellation; once it is aborted the request is torn down. */
  readonly signal?: AbortSignal;
}

export interface RequesterAnswer {
  readonly status: number;
  /** True when the body passed the cap; the rest was not read. */
  readonly bodyExceeded: boolean;
}

/**
 * Where a request failed: `connect` before the TLS session was up (nothing was sent), `sent` after it
 * (the partner may have received the request), `timeout` when the deadline passed. It carries no
 * message of the underlying error, which may repeat an address.
 */
export type RequesterPhase = 'connect' | 'sent' | 'timeout';

export class RequesterFailure extends Error {
  readonly phase: RequesterPhase;
  constructor(phase: RequesterPhase) {
    super(`outbound request failed (${phase})`);
    this.name = 'RequesterFailure';
    this.phase = phase;
  }
}

export function isRequesterFailure(value: unknown): value is RequesterFailure {
  return value instanceof RequesterFailure;
}

export type PinnedRequester = (request: PinnedRequest) => Promise<RequesterAnswer>;

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/**
 * A `lookup` that answers only the checked address, whatever name it is asked for (D-6): the
 * connection can never follow a second resolution of the name.
 */
export function pinnedLookup(address: string, family: 4 | 6) {
  return (_hostname: string, options: unknown, callback?: LookupCallback): void => {
    const done = (typeof options === 'function' ? options : callback) as LookupCallback;
    const all =
      typeof options === 'object' &&
      options !== null &&
      (options as { all?: unknown }).all === true;
    if (all) done(null, [{ address, family }]);
    else done(null, address, family);
  };
}

/** The `node:https` request options of one send; a test reads them to prove what is fixed. */
export function requestOptions(request: PinnedRequest) {
  const { target } = request;
  const isAddress = target.hostname === target.address || target.hostname.includes(':');
  return {
    host: target.hostname,
    port: target.port,
    path: target.path,
    method: 'POST',
    headers: {
      ...request.headers,
      host: target.hostname,
      'content-length': String(request.body.byteLength),
    },
    // the TLS server name is the original host name, never the pinned address (D-6)
    ...(isAddress ? {} : { servername: target.hostname }),
    lookup: pinnedLookup(target.address, target.family),
    // an own agent: no keep-alive, no session reuse across partners, no proxy (D-7)
    agent: new Agent({ keepAlive: false, maxCachedSessions: 0 }),
    rejectUnauthorized: true,
  } as const;
}

type HttpsRequest = (
  options: ReturnType<typeof requestOptions>,
  onResponse: (response: IncomingMessage) => void,
) => ClientRequest;

/**
 * Builds the requester. `request` is the `node:https` function; a test of this module passes a
 * capturing one. No other option exists.
 */
export function createHttpsRequester(
  internal: { readonly request?: HttpsRequest } = {},
): PinnedRequester {
  const send: HttpsRequest = internal.request ?? httpsRequest;
  return (request) =>
    new Promise<RequesterAnswer>((resolve, reject) => {
      // cancelled before dispatch: no request object, so no connection is even started
      if (request.signal?.aborted === true) {
        reject(new RequesterFailure('connect'));
        return;
      }
      let connected = false;
      let settled = false;
      const options = requestOptions(request);
      const finish = (outcome: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        request.signal?.removeEventListener('abort', onAbort);
        options.agent.destroy();
        outcome();
      };
      const fail = (phase: RequesterPhase): void => {
        finish(() => {
          reject(new RequesterFailure(phase));
        });
      };
      const req = send(options, (response) => {
        readCappedBody(response, request.maxResponseBytes).then(
          (body) => {
            if (body.exceeded) response.destroy();
            finish(() => {
              resolve(
                Object.freeze({ status: response.statusCode ?? 0, bodyExceeded: body.exceeded }),
              );
            });
          },
          () => {
            fail('sent');
          },
        );
      });
      const deadline = setTimeout(() => {
        fail('timeout');
        req.destroy();
      }, request.timeoutMs);
      const onAbort = (): void => {
        fail(connected ? 'sent' : 'connect');
        req.destroy();
      };
      request.signal?.addEventListener('abort', onAbort, { once: true });
      req.on('socket', (socket) => {
        (socket as TLSSocket).once('secureConnect', () => {
          connected = true;
        });
      });
      req.on('error', () => {
        fail(connected ? 'sent' : 'connect');
      });
      req.end(Buffer.from(request.body));
    });
}
