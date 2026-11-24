import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Test-only: a loopback stand-in of the private bucket's S3 endpoint (FIX-DIAG-009 plan section 5),
 * so the real R2 adapter, the byte store, the derived-object writer and the FFmpeg toolkit's download
 * run unchanged against it. Path-style `/<bucket>/<key>`; the signature in the query is not checked
 * (the adapter's signing has its own tests). `PUT` honours `if-none-match: *` (412 for an existing
 * object, as R2 under the signed upload); `GET` and `HEAD` answer the bytes and their length; a 404
 * for an absent key; `DELETE` is idempotent. Counts requests by method for assertions.
 */
export interface LocalObjectStore {
  readonly endpoint: string;
  readonly bucket: string;
  put(key: string, bytes: Uint8Array, contentType: string): void;
  get(key: string): { readonly bytes: Uint8Array; readonly contentType: string } | undefined;
  keys(): readonly string[];
  requests(method: string): number;
  /** The next `count` GET requests answer 503. */
  failReads(count: number): void;
  /** From now on GET answers without a length (chunked), as a stream that does not announce its size. */
  omitLength(omit: boolean): void;
  /** From now on GET answers a redirect to another key of the bucket (the reader must not follow). */
  redirectReads(redirect: boolean): void;
  close(): Promise<void>;
}

async function body(request: IncomingMessage): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return new Uint8Array(Buffer.concat(chunks));
}

export async function startLocalObjectStore(bucket: string): Promise<LocalObjectStore> {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  const counts = new Map<string, number>();
  let failingReads = 0;
  let chunked = false;
  let redirecting = false;
  const keyOf = (url: string | undefined): string | undefined => {
    const path = decodeURIComponent(new URL(url ?? '/', 'http://local').pathname);
    const prefix = `/${bucket}/`;
    return path.startsWith(prefix) ? path.slice(prefix.length) : undefined;
  };
  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const method = request.method ?? 'GET';
    counts.set(method, (counts.get(method) ?? 0) + 1);
    const key = keyOf(request.url);
    if (key === undefined) {
      response.writeHead(403).end();
      return;
    }
    const stored = objects.get(key);
    if (method === 'PUT') {
      const bytes = await body(request);
      if (stored !== undefined && request.headers['if-none-match'] === '*') {
        response.writeHead(412).end();
        return;
      }
      objects.set(key, {
        bytes,
        contentType: request.headers['content-type'] ?? 'application/octet-stream',
      });
      response.writeHead(200).end();
      return;
    }
    if (method === 'DELETE') {
      objects.delete(key);
      response.writeHead(204).end();
      return;
    }
    if (method === 'GET' && redirecting) {
      response.writeHead(302, { location: `/${bucket}/redirected/elsewhere` }).end();
      return;
    }
    if (method === 'GET' && failingReads > 0) {
      failingReads -= 1;
      response.writeHead(503).end();
      return;
    }
    if (stored === undefined) {
      response.writeHead(404).end();
      return;
    }
    if (method === 'GET' && chunked) {
      response.writeHead(200, { 'content-type': stored.contentType });
      const all = Buffer.from(stored.bytes);
      for (let at = 0; at < all.byteLength; at += 16_384) {
        response.write(all.subarray(at, at + 16_384));
      }
      response.end();
      return;
    }
    response.writeHead(200, {
      'content-type': stored.contentType,
      'content-length': String(stored.bytes.byteLength),
      etag: `"${String(stored.bytes.byteLength)}"`,
    });
    if (method === 'HEAD') response.end();
    else response.end(Buffer.from(stored.bytes));
  };
  const server: Server = createServer((request, response) => {
    handle(request, response).catch(() => {
      response.writeHead(500).end();
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${String(port)}`,
    bucket,
    put: (key, bytes, contentType) => {
      objects.set(key, { bytes: new Uint8Array(bytes), contentType });
    },
    get: (key) => objects.get(key),
    keys: () => [...objects.keys()].sort(),
    requests: (method) => counts.get(method) ?? 0,
    failReads: (count) => {
      failingReads = count;
    },
    omitLength: (omit) => {
      chunked = omit;
    },
    redirectReads: (redirect) => {
      redirecting = redirect;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}
