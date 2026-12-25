/**
 * A private bucket on `127.0.0.1` for the drills of a failing file store (FIX-PROD-004). Test-only,
 * excluded from the deployable build. The real R2 adapter of `@fixora/platform-storage` signs links
 * for it and asks it, so the adapter, its codes and its cancellation are the production ones; only
 * the bucket behind the address is a stand-in. No real provider is reached.
 *
 * It behaves like the bucket under a signed link: an expired link answers 403, an object is never
 * overwritten (412), an absent one is 404. The signature itself is not checked: it is proved against
 * the reference implementation in `platform/storage/src/storage.test.ts` and live by `r2.mjs prove`.
 */
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { SecretValue } from '@fixora/platform-config';
import { type ObjectStore, createR2ObjectStore } from '@fixora/platform-storage';

/**
 * `answering`: as the bucket does. `down`: every request is answered 503. `silent`: a request is
 * taken and never answered.
 */
export type BucketMode = 'answering' | 'down' | 'silent';

export interface BucketStandIn {
  /** The real R2 adapter, pointed at this server. */
  readonly store: ObjectStore;
  mode: BucketMode;
  /** Requests taken while `silent` and still open. */
  waiting(): number;
  /** The HEAD requests taken so far: what `verifyUpload` asked. */
  inspections(): number;
  close(): Promise<void>;
}

/** The instant a signed link ends, or `undefined` when it carries none. */
function endOf(url: URL): number | undefined {
  const parts = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(
    url.searchParams.get('X-Amz-Date') ?? '',
  );
  const seconds = Number(url.searchParams.get('X-Amz-Expires') ?? 'none');
  if (parts === null || !Number.isSafeInteger(seconds)) return undefined;
  const [year, month, day, hour, minute, second] = parts.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return Date.UTC(year, month - 1, day, hour, minute, second) + seconds * 1000;
}

export async function startBucketStandIn(
  options: { readonly linkSeconds?: number } = {},
): Promise<BucketStandIn> {
  const objects = new Map<string, { readonly type: string; readonly size: number }>();
  const held = new Set<ServerResponse>();
  let inspections = 0;

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (request.method === 'HEAD') inspections += 1;
    let size = 0;
    for await (const chunk of request) size += (chunk as Buffer).length;
    if (standIn.mode === 'silent') {
      held.add(response);
      response.on('close', () => held.delete(response));
      return;
    }
    if (standIn.mode === 'down') {
      response.writeHead(503).end();
      return;
    }
    const end = endOf(url);
    if (end === undefined || Date.now() >= end) {
      response.writeHead(403).end();
      return;
    }
    const stored = objects.get(url.pathname);
    if (request.method === 'PUT') {
      if (stored !== undefined && request.headers['if-none-match'] === '*') {
        response.writeHead(412).end();
        return;
      }
      objects.set(url.pathname, { type: request.headers['content-type'] ?? '', size });
      response.writeHead(200).end();
      return;
    }
    if (stored === undefined) {
      response.writeHead(404).end();
      return;
    }
    response
      .writeHead(200, { 'content-type': stored.type, 'content-length': String(stored.size) })
      .end(request.method === 'HEAD' ? undefined : Buffer.alloc(stored.size));
  };

  const server = createServer((request, response) => {
    handle(request, response).catch(() => {
      response.destroy();
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;

  const standIn: BucketStandIn = {
    store: createR2ObjectStore({
      settings: {
        accountId: '0'.repeat(32),
        bucket: 'drill-bucket',
        accessKeyId: new SecretValue('drill-access-key'),
        secretAccessKey: new SecretValue('drill-secret-key'),
        signedUrlTtlSeconds: options.linkSeconds ?? 900,
      },
      endpoint: `http://127.0.0.1:${String(port)}`,
    }),
    mode: 'answering',
    waiting: () => held.size,
    inspections: () => inspections,
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
  return standIn;
}

/** The upload link of an upload request's answer, with the headers it was signed with. */
export interface UploadLink {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}
export const uploadLinkOf = (data: Record<string, unknown>): UploadLink => ({
  url: String(data.upload_url),
  headers: data.required_headers as Record<string, string>,
});

/** Sends `size` bytes with the link, as the client's browser does (it sets the length itself). */
export async function putFile(link: UploadLink, size: number): Promise<number> {
  const headers = Object.entries(link.headers).filter(([name]) => name !== 'content-length');
  const response = await fetch(link.url, { method: 'PUT', headers, body: Buffer.alloc(size) });
  return response.status;
}
