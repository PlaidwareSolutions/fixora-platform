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
export type StreamEndReason =
  'client-closed' | 'lifetime' | 'shutdown' | 'slow-consumer' | 'failed';

interface OpenStream {
  end(reason: StreamEndReason): void;
}

/** The open streams of one process: their count is the capacity check, and shutdown ends them all. */
export class StreamRegistry {
  readonly #open = new Set<OpenStream>();

  get size(): number {
    return this.#open.size;
  }

  add(stream: OpenStream): void {
    this.#open.add(stream);
  }

  delete(stream: OpenStream): void {
    this.#open.delete(stream);
  }

  endAll(reason: StreamEndReason): void {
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
}

/**
 * Runs one opened status stream (FIX-API-006, decisions D4 to D6) and resolves with why it ended. The
 * caller has authenticated and authorised the request and cleared its deadline. The stream sends
 * `sync` first, then one `changed` event per notice for its resource, a comment line every heartbeat,
 * and ends at its lifetime, when the client goes, when the socket cannot take a write (never buffering
 * without bound), at shutdown, or if writing fails. Never rejects.
 */
export function runStatusStream(input: StatusStreamInput): Promise<StreamEndReason> {
  const { response, context, resource, notifier, settings, registry } = input;
  return new Promise<StreamEndReason>((resolve) => {
    let ended = false;
    let unsubscribe: () => void = () => undefined;
    const timers: {
      heartbeat?: ReturnType<typeof setInterval>;
      lifetime?: ReturnType<typeof setTimeout>;
    } = {};
    const onClose = (): void => {
      stream.end('client-closed');
    };
    const stream: OpenStream = {
      end(reason: StreamEndReason): void {
        if (ended) return;
        ended = true;
        clearInterval(timers.heartbeat);
        clearTimeout(timers.lifetime);
        registry.delete(stream);
        response.off('close', onClose);
        try {
          unsubscribe();
        } catch {
          // the notifier's failure to forget a listener cannot keep the stream open
        }
        if (reason === 'slow-consumer' || reason === 'failed') response.destroy();
        else if (!response.writableEnded) response.end();
        resolve(reason);
      },
    };
    const write = (chunk: string): void => {
      if (ended) return;
      let accepted: boolean;
      try {
        accepted = response.write(chunk);
      } catch {
        stream.end('failed');
        return;
      }
      if (!accepted) stream.end('slow-consumer'); // the client is not reading: it reconnects and refetches
    };
    registry.add(stream);
    response.once('close', onClose);
    try {
      response.writeHead(200, {
        ...correlationHeaders(context),
        'cache-control': 'no-store',
        'content-type': SSE_CONTENT_TYPE,
        'x-accel-buffering': 'no',
      });
      unsubscribe = notifier.subscribe(resource, (notice) => {
        write(formatChangedEvent(notice));
      });
    } catch {
      stream.end('failed');
      return;
    }
    write(formatSyncEvent(resource)); // every connection, a reconnect included, starts here (AC-01)
    timers.heartbeat = setInterval(() => {
      write(SSE_HEARTBEAT);
    }, settings.heartbeatMs);
    timers.lifetime = setTimeout(() => {
      stream.end('lifetime');
    }, settings.maxLifetimeMs);
  });
}
