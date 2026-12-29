import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { NEVER_CANCELLED } from '@fixora/platform-adapters';
import { ConfigError, SecretValue, loadServerConfig } from '@fixora/platform-config';
import { isAppError } from '@fixora/platform-errors';
import { afterEach, describe, expect, test } from 'vitest';

import * as entry from './index.js';
import {
  createR2ObjectStore,
  isObjectKey,
  objectKey,
  readObjectMetadata,
  storageSection,
  storageSettingsFrom,
  verifyUpload,
} from './index.js';
import { presignQuery, uriEncode } from './sigv4.js';
import { createMemoryObjectStore } from './testing.js';

const CONTEXT = {
  correlationId: '00000000-0000-4000-8000-000000000001',
  cancellation: NEVER_CANCELLED,
};
const ASSET = '6b1f8a52-1c3d-4e5f-8a9b-0c1d2e3f4a5b';
const KEY = `work-orders/wo-17/before/${ASSET}`;
const ACCOUNT = '0123456789abcdef0123456789abcdef';
const NOW = new Date('2026-10-31T12:00:00Z');
const settings = (ttl = 900) => ({
  accountId: ACCOUNT,
  bucket: 'fixora-staging-private',
  accessKeyId: new SecretValue('test-access-key'),
  secretAccessKey: new SecretValue('test-secret-key'),
  signedUrlTtlSeconds: ttl,
});

describe('the entry point', () => {
  test('exposes exactly the public contract', () => {
    expect(Object.keys(entry).sort()).toEqual(
      [
        'ASSET_ID_PATTERN',
        'DATA_CLASSIFICATIONS',
        'KEY_SEGMENT_PATTERN',
        'MAX_OBJECT_KEY_LENGTH',
        'MAX_SIGNED_URL_TTL_SECONDS',
        'PRIVACY_EXPORT_BUNDLE',
        'PRIVACY_EXPORT_PREFIX',
        'createPrivacyExportStorage',
        'createR2ObjectStore',
        'isContentType',
        'isObjectKey',
        'isSizeBytes',
        'objectKey',
        'optionalStorageSection',
        'optionalStorageSettingsFrom',
        'privacyExportKey',
        'privacyExportSection',
        'privacyExportSettingsFrom',
        'privacyExportWithoutStorage',
        'r2EndpointOrigin',
        'readObjectMetadata',
        'storageSection',
        'storageSettingsFrom',
        'verifyUpload',
        'withObjectBytes',
      ].sort(),
    );
  });
});

describe('Signature Version 4 (D3)', () => {
  /*
   * Reference values produced by botocore 1.35.99, AWS's own Python signer, for the same inputs (path
   * style, region auto, 2026-10-31T12:00:00Z), generated outside the repository as an independent
   * oracle. The signature covers the sorted canonical query, so parameters are compared, not their order.
   */
  const params = (url: string) => Object.fromEntries(new URL(url).searchParams);
  const BOTO_HOST = `https://${ACCOUNT}.r2.cloudflarestorage.com/fixora-staging-private/${KEY}`;

  test('a plain GET signs exactly as botocore does', () => {
    const query = presignQuery({
      method: 'GET',
      host: `${ACCOUNT}.r2.cloudflarestorage.com`,
      path: `/fixora-staging-private/${KEY}`,
      region: 'auto',
      service: 's3',
      accessKeyId: 'test-access-key',
      secretAccessKey: 'test-secret-key',
      expiresInSeconds: 900,
      now: NOW,
    });
    expect(new URLSearchParams(query).get('X-Amz-Signature')).toBe(
      'cf11ec32706af3f5e1aa5861d4ddb2203563f0b88792162028989b83779731d9',
    );
  });

  test("the adapter's read and upload links match botocore's, parameter for parameter", () => {
    const store = createR2ObjectStore({ settings: settings(), now: () => NOW });
    const read = store
      .signRead({ key: KEY, expiresInSeconds: 60, disposition: 'attachment' })
      .url.reveal();
    expect(read.split('?')[0]).toBe(BOTO_HOST);
    expect(params(read)).toEqual({
      'response-content-disposition': 'attachment',
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': 'test-access-key/20261031/auto/s3/aws4_request',
      'X-Amz-Date': '20261031T120000Z',
      'X-Amz-Expires': '60',
      'X-Amz-SignedHeaders': 'host',
      'X-Amz-Signature': '551454714ce43909c23882498474bec1734e34679bbe6bcc4d2a54fc99b3321a',
    });
    const upload = store
      .signUpload({ key: KEY, contentType: 'image/jpeg', contentLength: 52_431 })
      .url.reveal();
    expect(params(upload)).toEqual({
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': 'test-access-key/20261031/auto/s3/aws4_request',
      'X-Amz-Date': '20261031T120000Z',
      'X-Amz-Expires': '900',
      'X-Amz-SignedHeaders': 'content-length;content-type;host;if-none-match',
      'X-Amz-Signature': '63f0626201e713e7cdc07f5c189cd900b990c1581c55e0c4db78c44019bc1955',
    });
  });

  test('encodes every byte but the unreserved ones, keeping "/" in a path only', () => {
    expect(uriEncode('a b~c-d_e.f', true)).toBe('a%20b~c-d_e.f');
    expect(uriEncode('a/b', false)).toBe('a/b');
    expect(uriEncode('a/b', true)).toBe('a%2Fb');
    expect(uriEncode('é+=', true)).toBe('%C3%A9%2B%3D');
  });
});

describe('keys (D6)', () => {
  test("the owning domain's prefix and a UUID asset id; anything else is refused", () => {
    expect(objectKey('work-orders/wo-17/before', ASSET)).toBe(KEY);
    expect(isObjectKey(KEY)).toBe(true);
    for (const prefix of [
      '',
      '/work-orders',
      'work-orders/',
      'a//b',
      'a/../b',
      'a/./b',
      'Work-Orders',
      'a b',
      'a\\b',
    ])
      expect(() => objectKey(prefix, ASSET), prefix).toThrow(TypeError);
    for (const id of ['report.pdf', ASSET.toUpperCase(), '../x'])
      expect(() => objectKey('claims/c1/evidence', id), id).toThrow(TypeError);
    expect(isObjectKey('x'.repeat(513))).toBe(false);
  });
});

describe('the metadata contract (D2)', () => {
  const row = {
    asset_id: ASSET,
    owner_domain: 'service-execution',
    owner_entity_type: 'work_order',
    owner_entity_id: 'wo-17',
    bucket: 'fixora-staging-private',
    object_key: KEY,
    content_type: 'image/jpeg',
    size_bytes: 52_431,
    checksum: null,
    classification: 'RESTRICTED',
    retention_policy: 'evidence-standard',
    deletion_status: 'active',
    uploaded_by: 'user-1',
    uploaded_at: null,
    verified_at: null,
    processing_status: 'awaiting-upload',
  };

  test('a complete record is read into a frozen copy of exactly the contract', () => {
    const read = readObjectMetadata({ ...row, extra: 'dropped' });
    expect(read).toEqual(row);
    expect(Object.isFrozen(read)).toBe(true);
  });

  test('a record outside the contract is undefined', () => {
    for (const [field, value] of [
      ['asset_id', 'not-a-uuid'],
      ['owner_domain', 'Service Execution'],
      ['object_key', '../escape'],
      ['content_type', 'image/jpeg; charset=x'],
      ['size_bytes', 0],
      ['classification', 'SECRET'],
      ['retention_policy', ''],
      ['verified_at', 'yesterday'],
    ] as const)
      expect(readObjectMetadata({ ...row, [field]: value }), field).toBeUndefined();
  });
});

describe('the storage configuration section (D8)', () => {
  const source = {
    APP_ENV: 'development',
    NODE_ENV: 'test',
    SERVICE_NAME: 'fixora-api',
    SERVICE_VERSION: 'test',
    R2_ACCOUNT_ID: ACCOUNT,
    R2_BUCKET: 'fixora-staging-private',
    R2_ACCESS_KEY: 'id-1',
    R2_SECRET_KEY: 'very-secret',
    STORAGE_SIGNED_URL_TTL_SECONDS: '900',
  };

  test('five required fields, two secrets, no defaults; the settings keep the secrets redacted', () => {
    expect(Object.keys(storageSection.fields)).toEqual([
      'R2_ACCOUNT_ID',
      'R2_BUCKET',
      'R2_ACCESS_KEY',
      'R2_SECRET_KEY',
      'STORAGE_SIGNED_URL_TTL_SECONDS',
    ]);
    for (const [key, f] of Object.entries(storageSection.fields)) {
      expect(f.spec.presence, key).toBe('required');
      expect(f.spec.secret, key).toBe(key === 'R2_ACCESS_KEY' || key === 'R2_SECRET_KEY');
      expect(f.spec.owner).toBe('FIX-DATA-004');
    }
    const loaded = storageSettingsFrom(
      loadServerConfig({ source, sections: [storageSection] }).config.storage,
    );
    expect(loaded.bucket).toBe('fixora-staging-private');
    expect(loaded.signedUrlTtlSeconds).toBe(900);
    expect(JSON.stringify(loaded)).not.toContain('very-secret');
  });

  test('a malformed account or bucket, or a lifetime outside 1 to 604800 seconds, fails at startup', () => {
    for (const [key, value] of [
      ['R2_ACCOUNT_ID', 'not-an-account'],
      ['R2_BUCKET', 'Bad_Bucket'],
      ['STORAGE_SIGNED_URL_TTL_SECONDS', '0'],
      ['STORAGE_SIGNED_URL_TTL_SECONDS', '604801'],
      ['R2_SECRET_KEY', ''],
    ] as const)
      expect(
        () => loadServerConfig({ source: { ...source, [key]: value }, sections: [storageSection] }),
        key,
      ).toThrow(ConfigError);
  });
});

describe('the R2 adapter links (D4, D5)', () => {
  const store = createR2ObjectStore({ settings: settings(), now: () => NOW });

  test('an upload link is a PUT on this key that signs the content type and length, for the configured lifetime', () => {
    const upload = store.signUpload({ key: KEY, contentType: 'image/jpeg', contentLength: 52_431 });
    const url = new URL(upload.url.reveal());
    expect(url.origin).toBe(`https://${ACCOUNT}.r2.cloudflarestorage.com`);
    expect(url.pathname).toBe(`/fixora-staging-private/${KEY}`);
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe(
      'content-length;content-type;host;if-none-match',
    );
    expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
    expect(url.searchParams.get('X-Amz-Credential')).toBe(
      'test-access-key/20261031/auto/s3/aws4_request',
    );
    expect(upload.headers).toEqual({
      'content-type': 'image/jpeg',
      'content-length': '52431',
      'if-none-match': '*',
    });
    expect(upload.expiresAt.toISOString()).toBe('2026-10-31T12:15:00.000Z');
  });

  test('a read link is a GET with the disposition signed in; a shorter lifetime is allowed, a longer one refused', () => {
    const read = store.signRead({ key: KEY, expiresInSeconds: 60, disposition: 'attachment' });
    const url = new URL(read.url.reveal());
    expect(read.method).toBe('GET');
    expect(url.searchParams.get('response-content-disposition')).toBe('attachment');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('60');
    expect(() => store.signRead({ key: KEY, expiresInSeconds: 901 })).toThrow(TypeError);
    expect(() =>
      store.signUpload({ key: '../x', contentType: 'image/jpeg', contentLength: 1 }),
    ).toThrow(TypeError);
    expect(() => store.signUpload({ key: KEY, contentType: 'jpeg', contentLength: 1 })).toThrow(
      TypeError,
    );
    expect(() =>
      store.signUpload({ key: KEY, contentType: 'image/jpeg', contentLength: 0 }),
    ).toThrow(TypeError);
  });

  test('a link is a bearer credential: it prints redacted and never reaches JSON', () => {
    const upload = store.signUpload({ key: KEY, contentType: 'image/jpeg', contentLength: 1 });
    expect(String(upload.url)).toBe('[REDACTED]');
    expect(JSON.stringify(upload)).not.toContain('X-Amz-Signature');
  });
});

describe('server verification against an R2 stand-in (D7, AC-01)', () => {
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
  });

  /** A stand-in that re-derives each request's signature and answers with what it is told. */
  async function standIn(answer: { status: number; headers?: Record<string, string> }) {
    const seen: { signatureValid: boolean; method: string; path: string }[] = [];
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://stand-in');
      const date = url.searchParams.get('X-Amz-Date') ?? '';
      const at = new Date(
        `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${date.slice(9, 11)}:${date.slice(11, 13)}:${date.slice(13, 15)}Z`,
      );
      const expected = presignQuery({
        method: 'HEAD',
        host: request.headers.host ?? '',
        path: decodeURIComponent(url.pathname),
        region: 'auto',
        service: 's3',
        accessKeyId: 'test-access-key',
        secretAccessKey: 'test-secret-key',
        expiresInSeconds: Number(url.searchParams.get('X-Amz-Expires')),
        now: at,
      });
      seen.push({
        signatureValid: url.search.slice(1) === expected,
        method: request.method ?? '',
        path: url.pathname,
      });
      response.writeHead(answer.status, answer.headers ?? {});
      response.end();
    });
    servers.push(server);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address() as AddressInfo;
    const store = createR2ObjectStore({
      settings: settings(),
      endpoint: `http://127.0.0.1:${String(port)}`,
      now: () => NOW,
    });
    return { store, seen };
  }
  const expected = { key: KEY, contentType: 'image/jpeg', sizeBytes: 52_431 };

  test('a present object of the same size and type is verified, by a correctly signed HEAD', async () => {
    const { store, seen } = await standIn({
      status: 200,
      headers: { 'content-length': '52431', 'content-type': 'image/jpeg', etag: '"abc"' },
    });
    expect(await verifyUpload(store, expected, CONTEXT)).toEqual({
      outcome: 'verified',
      etag: '"abc"',
    });
    expect(seen).toEqual([
      { signatureValid: true, method: 'HEAD', path: `/fixora-staging-private/${KEY}` },
    ]);
  });

  test('a missing object, another size or another type is never verified', async () => {
    expect(await verifyUpload((await standIn({ status: 404 })).store, expected, CONTEXT)).toEqual({
      outcome: 'missing',
    });
    const other = await standIn({
      status: 200,
      headers: { 'content-length': '10', 'content-type': 'text/html' },
    });
    expect(await verifyUpload(other.store, expected, CONTEXT)).toEqual({
      outcome: 'mismatch',
      fields: ['size_bytes', 'content_type'],
    });
  });

  test('a provider that cannot answer is a PROVIDER failure, never verified, and names no key or link', async () => {
    const codeOf = async (work: Promise<unknown>) => {
      try {
        await work;
      } catch (error) {
        if (!isAppError(error)) return 'other';
        expect(JSON.stringify(error.details)).not.toContain('work-orders');
        return error.code;
      }
      return 'resolved';
    };
    expect(
      await codeOf(verifyUpload((await standIn({ status: 403 })).store, expected, CONTEXT)),
    ).toBe('PROVIDER_REJECTED');
    expect(
      await codeOf(verifyUpload((await standIn({ status: 503 })).store, expected, CONTEXT)),
    ).toBe('PROVIDER_UNAVAILABLE');
    expect(
      await codeOf(verifyUpload((await standIn({ status: 204 })).store, expected, CONTEXT)),
    ).toBe('PROVIDER_INVALID_RESPONSE');
    const refused = createR2ObjectStore({
      settings: settings(),
      endpoint: 'http://127.0.0.1:1',
      now: () => NOW,
    });
    expect(await codeOf(verifyUpload(refused, expected, CONTEXT))).toBe('PROVIDER_UNAVAILABLE');
  });
});

describe('review hardening', () => {
  test('inspect asks for an uncompressed answer, so Content-Length survives Cloudflare (FIX-DEP-005)', async () => {
    let sent: RequestInit | undefined;
    const store = createR2ObjectStore({
      settings: settings(),
      now: () => NOW,
      fetch: (_url, init) => {
        sent = init;
        return Promise.resolve(
          new Response(null, {
            status: 200,
            headers: { 'content-length': '7', 'content-type': 'image/jpeg' },
          }),
        );
      },
    });
    const found = await store.inspect(KEY, CONTEXT);
    expect(found).toMatchObject({ exists: true, sizeBytes: 7 });
    expect(new Headers(sent?.headers).get('accept-encoding')).toBe('identity');
  });

  test('a cancelled caller sends no request; a lifetime outside 1 to 604800 seconds is refused at construction', async () => {
    let calls = 0;
    const store = createR2ObjectStore({
      settings: settings(),
      now: () => NOW,
      fetch: () => {
        calls += 1;
        return Promise.resolve(new Response(null, { status: 200 }));
      },
    });
    const error = await verifyUpload(
      store,
      { key: KEY, contentType: 'image/jpeg', sizeBytes: 1 },
      { correlationId: CONTEXT.correlationId, cancellation: { aborted: true } },
    ).catch((e: unknown) => e);
    expect(isAppError(error) && error.code).toBe('PROVIDER_UNAVAILABLE');
    expect(calls).toBe(0);
    for (const ttl of [0, 604_801])
      expect(() => createR2ObjectStore({ settings: settings(ttl) }), String(ttl)).toThrow(
        TypeError,
      );
  });

  test('a response without a usable length is invalid, never a size mismatch; a stored type with parameters still matches', async () => {
    const respond = (headers: Record<string, string>) =>
      createR2ObjectStore({
        settings: settings(),
        now: () => NOW,
        fetch: () => Promise.resolve(new Response(null, { status: 200, headers })),
      });
    const expected = { key: KEY, contentType: 'image/jpeg', sizeBytes: 3 };
    for (const headers of [{ 'content-type': 'image/jpeg' }, { 'content-length': '0x3' }]) {
      const error = await verifyUpload(respond(headers), expected, CONTEXT).catch(
        (e: unknown) => e,
      );
      expect(isAppError(error) && error.code, JSON.stringify(headers)).toBe(
        'PROVIDER_INVALID_RESPONSE',
      );
    }
    expect(
      await verifyUpload(
        respond({ 'content-length': '3', 'content-type': 'Image/JPEG; charset=binary' }),
        expected,
        CONTEXT,
      ),
    ).toEqual({ outcome: 'verified', etag: undefined });
  });

  test('the in-memory store refuses an overwrite, records only links it returned, and checks the disposition', () => {
    const store = createMemoryObjectStore({ ttlSeconds: 300, now: () => NOW });
    store.put(KEY, { contentType: 'image/jpeg', sizeBytes: 1 });
    expect(() => {
      store.put(KEY, { contentType: 'image/jpeg', sizeBytes: 1 });
    }).toThrow(/already exists/);
    expect(() =>
      store.signUpload({
        key: KEY,
        contentType: 'image/jpeg',
        contentLength: 1,
        expiresInSeconds: 301,
      }),
    ).toThrow(TypeError);
    expect(() => store.signRead({ key: KEY, disposition: 'download' as never })).toThrow(TypeError);
    expect(store.issued()).toEqual([]);
  });
});

describe('the in-memory store', () => {
  test('runs the sign, upload, verify flow without a bucket', async () => {
    const store = createMemoryObjectStore({ ttlSeconds: 300, now: () => NOW });
    const upload = store.signUpload({ key: KEY, contentType: 'image/jpeg', contentLength: 52_431 });
    expect(upload.expiresAt.toISOString()).toBe('2026-10-31T12:05:00.000Z');
    expect(
      await verifyUpload(
        store,
        { key: KEY, contentType: 'image/jpeg', sizeBytes: 52_431 },
        CONTEXT,
      ),
    ).toEqual({
      outcome: 'missing',
    });
    store.put(KEY, { contentType: 'image/jpeg', sizeBytes: 52_431 });
    expect(
      await verifyUpload(
        store,
        { key: KEY, contentType: 'image/jpeg', sizeBytes: 52_431 },
        CONTEXT,
      ),
    ).toEqual({
      outcome: 'verified',
      etag: undefined,
    });
    expect(store.issued()).toEqual([{ method: 'PUT', key: KEY }]);
    expect(() => store.signRead({ key: KEY, expiresInSeconds: 301 })).toThrow(TypeError);
  });
});

describe('delete (FIX-DIAG-008, ADR-0017 phase 3)', () => {
  const adapter = (handler: (url: string, init: RequestInit | undefined) => Promise<Response>) =>
    createR2ObjectStore({
      settings: settings(),
      now: () => NOW,
      fetch: (url, init) =>
        handler(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url, init),
    });
  const codeOf = async (promise: Promise<unknown>): Promise<string> => {
    try {
      await promise;
    } catch (error) {
      return isAppError(error) ? error.code : 'NOT_AN_APP_ERROR';
    }
    return 'RESOLVED';
  };

  test('sends one signed DELETE of the key and resolves on 204, 200 and 404 (absent is success)', async () => {
    for (const status of [204, 200, 404]) {
      const seen: { url: string; method: string | undefined }[] = [];
      const store = adapter((url, init) => {
        seen.push({ url, method: init?.method });
        return Promise.resolve(new Response(null, { status }));
      });
      await expect(store.delete(KEY, CONTEXT)).resolves.toBeUndefined();
      expect(seen).toHaveLength(1);
      expect(seen[0]?.method).toBe('DELETE');
      expect(seen[0]?.url).toContain(`/fixora-staging-private/${KEY}?`);
      expect(seen[0]?.url).toContain('X-Amz-Signature=');
    }
  });

  test('a refusal is PROVIDER_REJECTED, an overload PROVIDER_UNAVAILABLE, an odd answer PROVIDER_INVALID_RESPONSE', async () => {
    const codes: Record<number, string> = {
      401: 'PROVIDER_REJECTED',
      403: 'PROVIDER_REJECTED',
      429: 'PROVIDER_UNAVAILABLE',
      503: 'PROVIDER_UNAVAILABLE',
      302: 'PROVIDER_INVALID_RESPONSE',
      400: 'PROVIDER_INVALID_RESPONSE',
    };
    for (const [status, code] of Object.entries(codes)) {
      const store = adapter(() => Promise.resolve(new Response(null, { status: Number(status) })));
      expect(await codeOf(store.delete(KEY, CONTEXT)), status).toBe(code);
    }
  });

  test('a failed request is an unknown outcome (a write is never assumed not to have happened); a cancelled caller sends nothing', async () => {
    const failing = adapter(() => Promise.reject(new Error('socket hang up')));
    expect(await codeOf(failing.delete(KEY, CONTEXT))).toBe('PROVIDER_OUTCOME_UNKNOWN');
    let calls = 0;
    const store = adapter(() => {
      calls += 1;
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    const aborted = new AbortController();
    aborted.abort();
    expect(await codeOf(store.delete(KEY, { ...CONTEXT, cancellation: aborted.signal }))).toBe(
      'PROVIDER_UNAVAILABLE',
    );
    expect(calls).toBe(0);
  });

  test('refuses a key that is not a valid object key before any request', async () => {
    let calls = 0;
    const store = adapter(() => {
      calls += 1;
      return Promise.resolve(new Response(null, { status: 204 }));
    });
    await expect(store.delete('../escape', CONTEXT)).rejects.toThrow(TypeError);
    expect(calls).toBe(0);
  });

  test('the memory store deletes idempotently, records the keys and can be made to fail', async () => {
    const store = createMemoryObjectStore();
    store.put(KEY, { contentType: 'video/mp4', sizeBytes: 5 });
    await store.delete(KEY, CONTEXT);
    await store.delete(KEY, CONTEXT);
    expect(await store.inspect(KEY, CONTEXT)).toEqual({ exists: false });
    expect(store.deleted()).toEqual([KEY, KEY]);
    store.failDeletes(new Error('down'));
    await expect(store.delete(KEY, CONTEXT)).rejects.toThrow('down');
  });
});

describe('list (FIX-PROD-005 plan section 17)', () => {
  const PREFIX = `exports/privacy/${ASSET}`;
  const page = (keys: readonly string[], count = keys.length): string =>
    `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">` +
    `<Name>fixora-staging-private</Name><Prefix>${PREFIX}/</Prefix><KeyCount>${String(count)}</KeyCount>` +
    `<MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>` +
    keys.map((key) => `<Contents><Key>${key}</Key><Size>5</Size></Contents>`).join('') +
    `</ListBucketResult>`;
  const answering = (status: number, body: string, seen: string[] = []) =>
    createR2ObjectStore({
      settings: settings(),
      now: () => NOW,
      fetch: (url) => {
        seen.push(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url);
        return Promise.resolve(new Response(body, { status }));
      },
    });
  const codeOf = async (promise: Promise<unknown>): Promise<string> => {
    try {
      await promise;
    } catch (error) {
      return isAppError(error) ? error.code : 'NOT_AN_APP_ERROR';
    }
    return 'RESOLVED';
  };

  test('one signed read of the bucket, for the prefix and its slash; the keys as they are stored', async () => {
    const seen: string[] = [];
    const keys = [`${PREFIX}/bundle.zip`, `${PREFIX}/a-later-section.json`];
    expect(await answering(200, page(keys), seen).list(PREFIX, CONTEXT)).toEqual(keys);
    expect(await answering(200, page([])).list(PREFIX, CONTEXT)).toEqual([]);
    const url = new URL(seen[0] ?? '');
    expect(seen).toHaveLength(1);
    expect(url.pathname).toBe('/fixora-staging-private');
    expect(url.searchParams.get('list-type')).toBe('2');
    expect(url.searchParams.get('prefix')).toBe(`${PREFIX}/`);
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
  });

  test('an answer that does not say what is there is a failure, never "nothing there"', async () => {
    const cases: readonly (readonly [number, string, string])[] = [
      [401, '', 'PROVIDER_REJECTED'],
      [403, '', 'PROVIDER_REJECTED'],
      [429, '', 'PROVIDER_UNAVAILABLE'],
      [503, '', 'PROVIDER_UNAVAILABLE'],
      [404, '', 'PROVIDER_INVALID_RESPONSE'],
      [200, '', 'PROVIDER_INVALID_RESPONSE'],
      [200, '<html><KeyCount>0</KeyCount></html>', 'PROVIDER_INVALID_RESPONSE'],
      [200, page([], 2), 'PROVIDER_INVALID_RESPONSE'],
      [200, page([`work-orders/${ASSET}`]), 'PROVIDER_INVALID_RESPONSE'],
    ];
    for (const [status, body, code] of cases) {
      expect(await codeOf(answering(status, body).list(PREFIX, CONTEXT)), body).toBe(code);
    }
    const failing = createR2ObjectStore({
      settings: settings(),
      fetch: () => Promise.reject(new Error('socket hang up')),
    });
    expect(await codeOf(failing.list(PREFIX, CONTEXT))).toBe('PROVIDER_UNAVAILABLE');
  });

  test('a bad prefix and a cancelled caller send nothing', async () => {
    const seen: string[] = [];
    const store = answering(200, page([]), seen);
    for (const prefix of ['', '../x', `${PREFIX}/`]) {
      await expect(store.list(prefix, CONTEXT)).rejects.toThrow(TypeError);
    }
    const aborted = new AbortController();
    aborted.abort();
    expect(await codeOf(store.list(PREFIX, { ...CONTEXT, cancellation: aborted.signal }))).toBe(
      'PROVIDER_UNAVAILABLE',
    );
    expect(seen).toEqual([]);
  });

  test('the memory store lists what is under the prefix only', async () => {
    const store = createMemoryObjectStore();
    for (const key of [`${PREFIX}/bundle.zip`, `${PREFIX}0/bundle.zip`, KEY]) {
      store.put(key, { contentType: 'application/zip', sizeBytes: 5 });
    }
    expect(await store.list(PREFIX, CONTEXT)).toEqual([`${PREFIX}/bundle.zip`]);
  });
});

describe('r2EndpointOrigin (FIX-DIAG-009)', () => {
  test('is the origin the adapter signs for by default, and refuses anything but an account id', () => {
    expect(entry.r2EndpointOrigin(ACCOUNT)).toBe(`https://${ACCOUNT}.r2.cloudflarestorage.com`);
    const link = createR2ObjectStore({ settings: settings(), now: () => NOW }).signRead({
      key: KEY,
    });
    expect(new URL(link.url.reveal()).origin).toBe(entry.r2EndpointOrigin(ACCOUNT));
    for (const bad of ['', 'evil.example.com/x', ACCOUNT.toUpperCase(), `${ACCOUNT}0`]) {
      expect(() => entry.r2EndpointOrigin(bad)).toThrow(TypeError);
    }
  });
});
