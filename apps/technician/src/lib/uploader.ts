/**
 * The direct upload to storage with a signed link (FIX-HO-005 D5; Client Standard section 15),
 * copied for the contractor app by FIX-CON-005 and for the technician app by FIX-TECH-010 (D-6).
 *
 * The link is a credential. It is held by the caller for one attempt, used here and dropped; it is
 * never stored, logged, reported, put in a URL or an error message. A failure is classified into a
 * closed outcome and **the thrown value is never read**, because the message of a network error can
 * contain the address. The only code that opens a connection to storage is `xhrTransport`.
 *
 * Headers: the server's `required_headers` are sent unchanged except `content-length`, which a
 * browser forbids a script to set and sets itself from the body; the body size is checked against
 * the signed length first, so a different file can never go out under another file's link.
 */
export interface UploadLink {
  readonly url: string;
  readonly method: 'PUT';
  readonly headers: Readonly<Record<string, unknown>>;
  readonly expiresAt: Date;
}

export type PutOutcome =
  /** 2xx: the object is stored. */
  | { readonly kind: 'stored' }
  /** 412: the store refuses to overwrite, so an earlier attempt of this asset landed. */
  | { readonly kind: 'exists' }
  /** The link ended before this attempt started (the local clock); nothing was sent. */
  | { readonly kind: 'expired' }
  /** The body is not the file the link was signed for; nothing was sent. */
  | { readonly kind: 'mismatch' }
  /** Any other HTTP answer. */
  | { readonly kind: 'refused' }
  /** No answer, or an answer the browser hides (offline, a refused or expired link without CORS headers). */
  | { readonly kind: 'network' };

export interface TransportRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Blob;
  readonly onProgress?: ((sent: number, total: number) => void) | undefined;
  readonly signal?: AbortSignal | undefined;
  /**
   * How long the request may take: the time the link has left, the one upload setting there is
   * (the server's link lifetime). The client invents no value of its own (FIX-HO-005 m-6).
   */
  readonly timeoutMs?: number | undefined;
}

/** Resolves with the HTTP status; rejects (with nothing the caller reads) when there was no answer. */
export type Transport = (request: TransportRequest) => Promise<{ readonly status: number }>;

const FORBIDDEN_HEADERS = new Set(['content-length', 'host']);

export function sendableHeaders(
  headers: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value !== 'string' || FORBIDDEN_HEADERS.has(name.toLowerCase())) continue;
    out[name] = value;
  }
  return out;
}

export async function putObject(input: {
  readonly link: UploadLink;
  readonly body: Blob;
  readonly transport: Transport;
  readonly now: () => number;
  readonly onProgress?: ((sent: number, total: number) => void) | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<PutOutcome> {
  const { link, body } = input;
  if (input.now() >= link.expiresAt.getTime()) return { kind: 'expired' };
  const declared = Object.entries(link.headers).find(
    ([name]) => name.toLowerCase() === 'content-length',
  )?.[1];
  if (
    (typeof declared === 'string' || typeof declared === 'number') &&
    String(body.size) !== String(declared)
  ) {
    return { kind: 'mismatch' };
  }
  try {
    const answer = await input.transport({
      url: link.url,
      headers: sendableHeaders(link.headers),
      body,
      onProgress: input.onProgress,
      signal: input.signal,
      timeoutMs: Math.max(1, link.expiresAt.getTime() - input.now()),
    });
    if (answer.status >= 200 && answer.status < 300) return { kind: 'stored' };
    if (answer.status === 412) return { kind: 'exists' };
    return { kind: 'refused' };
  } catch {
    return { kind: 'network' };
  }
}

/** The browser transport: XMLHttpRequest, because `fetch` reports no upload progress. */
export const xhrTransport: Transport = (request) =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', request.url);
    for (const [name, value] of Object.entries(request.headers)) xhr.setRequestHeader(name, value);
    xhr.withCredentials = false;
    if (request.timeoutMs !== undefined) xhr.timeout = request.timeoutMs;
    xhr.ontimeout = () => {
      reject(new Error('upload timed out'));
    };
    if (request.onProgress !== undefined) {
      const report = request.onProgress;
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) report(event.loaded, event.total);
      };
    }
    xhr.onload = () => {
      resolve({ status: xhr.status });
    };
    xhr.onerror = () => {
      reject(new Error('upload failed'));
    };
    xhr.onabort = () => {
      reject(new Error('upload aborted'));
    };
    request.signal?.addEventListener('abort', () => {
      xhr.abort();
    });
    xhr.send(request.body);
  });
