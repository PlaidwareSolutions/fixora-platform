/**
 * The loopback object storage of the browser suites (FIX-HO-005 D10). Test-only, under
 * `src/test-support/`, excluded from the deployable build.
 *
 * The in-memory object store signs `memory://` links, which no browser can reach. This wraps it:
 * every upload link points at a small HTTP server on `127.0.0.1` that behaves like the bucket does
 * under the signed link of `@fixora/platform-storage` and the bucket's CORS rule: the method, the
 * signed `content-type` and `if-none-match`, and the exact byte count are checked; an object is
 * never overwritten (412); an expired, unknown or refused link answers 403 **without** CORS headers
 * (so the browser reports an opaque network failure, as it does for R2, FIX-DEP-005). The bytes are
 * counted and dropped; only the key, type and size reach the memory store, which `ConfirmMediaUpload`
 * then inspects like any store.
 *
 * Controls for the tests (reached through the E2E control server, never the browser): expire every
 * link issued so far, refuse the next N uploads, and read how many objects exist (counts and sizes,
 * never a key or a link).
 */
import { randomUUID } from 'node:crypto';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';

import { SecretValue } from '@fixora/platform-config';
import type {
  ObjectStore,
  SignReadInput,
  SignUploadInput,
  SignedUpload,
} from '@fixora/platform-storage';
import { createMemoryObjectStore } from '@fixora/platform-storage/testing';

interface IssuedLink {
  readonly key: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly expiresAt: Date;
  expired: boolean;
}

export interface E2eStorage {
  readonly store: ObjectStore;
  listen(port: number): Promise<void>;
  close(): Promise<void>;
  expireLinks(): void;
  refuseNext(count: number): void;
  objects(): { readonly count: number; readonly sizes: readonly number[] };
}

export function createE2eStorage(options: {
  readonly webOrigin: string;
  readonly origin: () => string;
}): E2eStorage {
  const memory = createMemoryObjectStore({ ttlSeconds: 900 });
  const links = new Map<string, IssuedLink>();
  const sizes: number[] = [];
  let refusals = 0;

  const store: ObjectStore = Object.freeze({
    bucket: memory.bucket,
    signUpload(input: SignUploadInput): SignedUpload {
      const signed = memory.signUpload(input);
      const token = randomUUID();
      links.set(token, {
        key: input.key,
        headers: signed.headers,
        expiresAt: signed.expiresAt,
        expired: false,
      });
      return Object.freeze({
        method: signed.method,
        url: new SecretValue(`${options.origin()}/upload/${token}`),
        headers: signed.headers,
        expiresAt: signed.expiresAt,
      });
    },
    signRead: (input: SignReadInput) => memory.signRead(input),
    inspect: (key: string, context: Parameters<ObjectStore['inspect']>[1]) =>
      memory.inspect(key, context),
    delete: (key: string, context: Parameters<ObjectStore['delete']>[1]) =>
      memory.delete(key, context),
  });

  // FIX-VS-003 part 2a: `webOrigin` may name several app origins (comma separated); the answer
  // names the requesting one when it is listed, so the contractor app can upload too
  const allowed = options.webOrigin.split(',').map((origin) => origin.trim());
  const corsFor = (request: IncomingMessage) => {
    const asked = request.headers.origin;
    return {
      'access-control-allow-origin':
        asked !== undefined && allowed.includes(asked) ? asked : (allowed[0] ?? ''),
      vary: 'Origin',
      'access-control-allow-methods': 'PUT',
      'access-control-allow-headers': 'content-type, if-none-match',
      'access-control-max-age': '3600',
    };
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const match = /^\/upload\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (request.method === 'OPTIONS') {
      response.writeHead(204, corsFor(request)).end();
      return;
    }
    const link = match === null ? undefined : links.get(match[1] ?? '');
    if (request.method !== 'PUT' || link === undefined) {
      response.writeHead(403).end();
      return;
    }
    // drain the body whatever the answer is, counting only
    let received = 0;
    for await (const chunk of request) received += (chunk as Buffer).length;
    if (refusals > 0) {
      refusals -= 1;
      response.writeHead(403).end();
      return;
    }
    if (link.expired || Date.now() >= link.expiresAt.getTime()) {
      response.writeHead(403).end();
      return;
    }
    const type = request.headers['content-type'];
    const none = request.headers['if-none-match'];
    if (
      type === undefined ||
      type !== link.headers['content-type'] ||
      none !== link.headers['if-none-match'] ||
      String(received) !== link.headers['content-length']
    ) {
      response.writeHead(403).end();
      return;
    }
    try {
      memory.put(link.key, { contentType: type, sizeBytes: received });
    } catch {
      response.writeHead(412, corsFor(request)).end();
      return;
    }
    sizes.push(received);
    response.writeHead(200, corsFor(request)).end();
  };

  const server = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });

  return {
    store,
    listen: (port) =>
      new Promise((resolve) => {
        server.listen(port, '127.0.0.1', resolve);
      }),
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
    expireLinks() {
      for (const link of links.values()) link.expired = true;
    },
    refuseNext(count) {
      refusals = count;
    },
    objects: () => ({ count: sizes.length, sizes: [...sizes] }),
  };
}
