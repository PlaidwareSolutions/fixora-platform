/**
 * The reader of a status stream (FIX-API-006; FIX-OPSW-014 D-5): `fetch`, never `EventSource`, so the
 * credential travels as a header and never in a URL. A stream only says "read again": the reader
 * reports that a `sync` or a `changed` event arrived and nothing of what it carried, so no caller can
 * show a notice's content (FIX-OPSW-014 D-7).
 */

/** `sync`: the first event of a connection, read now. `changed`: read again. */
export interface StatusStreamEvent {
  readonly kind: 'sync' | 'changed';
}

/**
 * How a stream ended. `ended`: the server closed a stream it had opened (its lifetime, a deploy).
 * `refused`: it never opened, with the status. `failed`: the network, an answer that is no event
 * stream, or a stream that broke. `closed`: the caller closed it.
 */
export type StatusStreamEnd =
  | { readonly kind: 'ended' }
  | { readonly kind: 'refused'; readonly status: number }
  | { readonly kind: 'failed' }
  | { readonly kind: 'closed' };

export interface StatusStream {
  /** Resolves once, when the stream is over; never rejects. */
  readonly done: Promise<StatusStreamEnd>;
  /** Ends the stream; `done` resolves `closed` unless it had ended already. */
  close(): void;
}

/** The most of one line the reader keeps; a longer one is not a status stream. Not a policy. */
export const MAX_STREAM_LINE_LENGTH = 8 * 1024;

const EVENT_STREAM = /^text\/event-stream\s*(;|$)/i;
const KINDS: Readonly<Record<string, StatusStreamEvent['kind']>> = Object.freeze({
  sync: 'sync',
  changed: 'changed',
});

/**
 * Parses server-sent events as they arrive: lines end with LF, CRLF or CR; a line starting with `:` is
 * a comment (the heartbeat); a blank line ends an event. Only the event's name is read; an event of
 * another name, or with no name, is ignored. Returns `false` when a line is too long.
 */
export function createEventParser(
  onEvent: (event: StatusStreamEvent) => void,
): (chunk: string) => boolean {
  let line = '';
  let name: string | undefined;
  let afterCarriageReturn = false;
  const endLine = (): void => {
    if (line === '') {
      const kind = name === undefined ? undefined : KINDS[name];
      name = undefined;
      if (kind !== undefined) onEvent(Object.freeze({ kind }));
      return;
    }
    if (line.startsWith('event:')) name = line.slice(6).replace(/^ /, '');
    else if (line === 'event') name = '';
    line = '';
  };
  return (chunk) => {
    for (const character of chunk) {
      if (afterCarriageReturn) {
        afterCarriageReturn = false;
        if (character === '\n') continue;
      }
      if (character === '\n' || character === '\r') {
        afterCarriageReturn = character === '\r';
        endLine();
        continue;
      }
      if (line.length >= MAX_STREAM_LINE_LENGTH) return false;
      line += character;
    }
    return true;
  };
}

export interface OpenStreamInput {
  readonly fetch: typeof globalThis.fetch;
  readonly url: string;
  /** Resolves the request headers, the credential among them; a rejection is `failed`. */
  readonly headers: () => Promise<Record<string, string>>;
  readonly credentials: 'omit' | 'same-origin';
  readonly onEvent: (event: StatusStreamEvent) => void;
  readonly signal?: AbortSignal;
}

/** Opens one stream and reads it to its end. No timer: a stream has no client deadline. */
export function openStream(input: OpenStreamInput): StatusStream {
  const controller = new AbortController();
  const state: { closed: boolean; reader?: ReadableStreamDefaultReader<Uint8Array> } = {
    closed: false,
  };
  // read through a function: the flag changes while a read waits
  const isClosed = (): boolean => state.closed;
  const close = (): void => {
    state.closed = true;
    controller.abort();
    // a body that does not follow the request's signal is still given up
    void state.reader?.cancel().catch(() => undefined);
  };
  if (input.signal?.aborted === true) close();
  input.signal?.addEventListener('abort', close, { once: true });

  async function run(): Promise<StatusStreamEnd> {
    let response: Response;
    try {
      const headers = await input.headers();
      if (isClosed()) return { kind: 'closed' };
      response = await input.fetch(input.url, {
        method: 'GET',
        headers,
        signal: controller.signal,
        credentials: input.credentials,
        cache: 'no-store',
        redirect: 'error',
      });
    } catch {
      return isClosed() ? { kind: 'closed' } : { kind: 'failed' };
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return { kind: 'refused', status: response.status };
    }
    if (response.body === null || !EVENT_STREAM.test(response.headers.get('content-type') ?? '')) {
      controller.abort();
      return isClosed() ? { kind: 'closed' } : { kind: 'failed' };
    }
    const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
    state.reader = reader;
    if (isClosed()) {
      await reader.cancel().catch(() => undefined);
      return { kind: 'closed' };
    }
    const decoder = new TextDecoder();
    const parse = createEventParser((event) => {
      // a caller that closed the stream hears nothing more of it
      if (!isClosed()) input.onEvent(event);
    });
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (isClosed()) return { kind: 'closed' };
        if (done) return { kind: 'ended' };
        if (!parse(decoder.decode(value, { stream: true }))) {
          controller.abort();
          return { kind: 'failed' };
        }
      }
    } catch {
      return isClosed() ? { kind: 'closed' } : { kind: 'failed' };
    }
  }

  const done = run()
    .catch((): StatusStreamEnd => ({ kind: 'failed' }))
    .finally(() => {
      input.signal?.removeEventListener('abort', close);
    });
  return Object.freeze({ done, close });
}
