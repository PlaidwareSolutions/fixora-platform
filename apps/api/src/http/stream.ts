import type { ServerResponse } from 'node:http';

import { type RequestContext, correlationHeaders } from '@fixora/platform-observability';
import {
  SSE_CONTENT_TYPE,
  SSE_HEARTBEAT,
  type StatusNotifier,
  type StreamResource,
  formatChangedEvent,
  formatSyncEvent,
} from '@fixora/platform-realtime';

/** The three status-stream settings (FIX-API-006, decision D9), each stated by the environment. */
export interface StreamSettings {
  /** Interval of the keep-alive comment line, in milliseconds. */
  readonly heartbeatMs: number;
  /** Longest a stream stays open before the client reconnects and is re-authorised (D5). */
  readonly maxLifetimeMs: number;
  /** Most streams one process holds open at once (D3). */
  readonly maxStreams: number;
}

/** Why a stream ended, for its log line (D6). */
export type StreamEndReason = 'client-closed' | 'lifetime' | 'shutdown' | 'failed';

interface OpenStream {
  end(reason: StreamEndReason): void;
}

/**
 * The open streams of one process: their count is the capacity check, and shutdown ends them all and
 * closes the registry, so a stream still being authorised when shutdown began is refused, not opened.
 */
export class StreamRegistry {
  readonly #open = new Set<OpenStream>();
  #closed = false;

  get size(): number {
    return this.#open.size;
  }

  /** True once shutdown ended the streams: no new stream opens. */
  get closed(): boolean {
    return this.#closed;
  }

  add(stream: OpenStream): void {
    this.#open.add(stream);
  }

  delete(stream: OpenStream): void {
    this.#open.delete(stream);
  }

  endAll(reason: StreamEndReason): void {
    this.#closed = true;
    for (const stream of [...this.#open]) stream.end(reason);
  }
}

export interface StatusStreamInput {
  readonly response: ServerResponse;
  readonly context: RequestContext;
  readonly resource: StreamResource;
  readonly notifier: StatusNotifier;
  readonly settings: StreamSettings;
  readonly registry: StreamRegistry;
  /** Headers the response also carries: the request's CORS headers (FIX-SEC-002, decision D9). */
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * Runs one opened status stream (FIX-API-006, decisions D4 to D6) and resolves with why it ended. The
 * caller has authenticated and authorised the request and cleared its deadline. The stream sends
 * `sync` first, then one `changed` event per notice for its resource, a comment line every heartbeat,
 * and ends at its lifetime, when the client goes, at shutdown, or if writing fails. While the socket
 * cannot take more (Node's buffer is full) nothing more is written: heartbeats are skipped and only the
 * newest notice is kept, written when the socket drains, so the buffer stays bounded without dropping
 * a client that is slow for a moment; a notice only says "refetch", so the newest one covers the
 * others (D6, amended in review). Never rejects.
 */
export function runStatusStream(input: StatusStreamInput): Promise<StreamEndReason> {
  const { response, context, resource, notifier, settings, registry } = input;
  return new Promise<StreamEndReason>((resolve) => {
    let ended = false;
    const hasEnded = (): boolean => ended; // set by end(), which a write can call synchronously
    let congested = false;
    let pending: string | undefined; // the newest notice not yet written while congested
    let unsubscribe: () => void = () => undefined;
    const timers: {
      heartbeat?: ReturnType<typeof setInterval>;
      lifetime?: ReturnType<typeof setTimeout>;
    } = {};
    const stream: OpenStream = {
      end(reason: StreamEndReason): void {
        if (ended) return;
        ended = true;
        clearInterval(timers.heartbeat);
        clearTimeout(timers.lifetime);
        registry.delete(stream);
        response.off('close', onClose);
        response.off('drain', onDrain);
        try {
          unsubscribe();
        } catch {
          // the notifier's failure to forget a listener cannot keep the stream open
        }
        if (reason === 'failed') response.destroy();
        else if (!response.writableEnded) response.end();
        resolve(reason);
      },
    };
    function onClose(): void {
      stream.end('client-closed');
    }
    function write(chunk: string): void {
      if (ended) return;
      let accepted: boolean;
      try {
        accepted = response.write(chunk);
      } catch {
        stream.end('failed');
        return;
      }
      if (!accepted) congested = true;
    }
    function onDrain(): void {
      congested = false;
      const next = pending;
      pending = undefined;
      if (next !== undefined) write(next);
    }
    const notify = (chunk: string): void => {
      if (congested) pending = chunk;
      else write(chunk);
    };
    registry.add(stream);
    response.once('close', onClose);
    response.on('drain', onDrain);
    try {
      response.writeHead(200, {
        ...input.headers,
        ...correlationHeaders(context),
        'cache-control': 'no-store',
        'content-type': SSE_CONTENT_TYPE,
        'x-accel-buffering': 'no',
      });
      unsubscribe = notifier.subscribe(resource, (notice) => {
        notify(formatChangedEvent(notice));
      });
    } catch {
      stream.end('failed');
      return;
    }
    write(formatSyncEvent(resource)); // every connection, a reconnect included, starts here (AC-01)
    if (hasEnded()) return; // the first write failed: no timer may be armed after end() ran
    timers.heartbeat = setInterval(() => {
      if (!congested) write(SSE_HEARTBEAT); // a congested socket is not idle
    }, settings.heartbeatMs);
    timers.lifetime = setTimeout(() => {
      stream.end('lifetime');
    }, settings.maxLifetimeMs);
  });
}
