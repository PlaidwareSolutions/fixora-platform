import {
  PROVIDER_INVALID_RESPONSE,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
  providerFailure,
} from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';

import { type StorageSettings, MAX_SIGNED_URL_TTL_SECONDS } from './config.js';
import { isObjectKey } from './keys.js';
import { isContentType, isSizeBytes } from './metadata.js';
import { presignQuery } from './sigv4.js';
import type {
  ObjectStore,
  SignReadInput,
  SignUploadInput,
  SignedRead,
  SignedUpload,
  StoredObject,
} from './store.js';

const PROVIDER = 'r2';
const REGION = 'auto';
const SERVICE = 's3';

export interface R2ObjectStoreOptions {
  readonly settings: StorageSettings;
  /** The S3 endpoint; `https://<account>.r2.cloudflarestorage.com` by default. Tests point it at a stand-in. */
  readonly endpoint?: string;
  /** The clock; injected for deterministic tests. */
  readonly now?: () => Date;
  /** The HTTP client for `inspect`; the global `fetch` by default. */
  readonly fetch?: typeof fetch;
}

/**
 * The Cloudflare R2 adapter of `ObjectStore` (FIX-DATA-004, decisions D3 to D7): Signature Version 4
 * links on `node:crypto` against R2's S3-compatible endpoint, path-style (`/<bucket>/<key>`), region
 * `auto`. It imports no SDK. Its failures are the FIX-PLAT-008 `PROVIDER_*` codes, provider `r2`;
 * nothing it raises carries a link, a key or a credential.
 */
export function createR2ObjectStore(options: R2ObjectStoreOptions): ObjectStore {
  const { settings } = options;
  const endpoint = new URL(
    options.endpoint ?? `https://${settings.accountId}.r2.cloudflarestorage.com`,
  );
  const now = options.now ?? ((): Date => new Date());
  const http = options.fetch ?? fetch;

  const lifetime = (requested: number | undefined): number => {
    if (requested === undefined) return settings.signedUrlTtlSeconds;
    if (
      !Number.isSafeInteger(requested) ||
      requested < 1 ||
      requested > settings.signedUrlTtlSeconds
    ) {
      throw new TypeError(
        `expiresInSeconds must be an integer from 1 to the configured ${String(settings.signedUrlTtlSeconds)}`,
      );
    }
    return Math.min(requested, MAX_SIGNED_URL_TTL_SECONDS);
  };

  const sign = (
    method: 'GET' | 'PUT' | 'HEAD',
    key: string,
    expiresInSeconds: number,
    issuedAt: Date,
    headers?: Record<string, string>,
    query?: Record<string, string>,
  ): string => {
    const path = `${endpoint.pathname.replace(/\/$/, '')}/${settings.bucket}/${key}`;
    const signed = presignQuery({
      method,
      host: endpoint.host,
      path,
      region: REGION,
      service: SERVICE,
      accessKeyId: settings.accessKeyId.reveal(),
      secretAccessKey: settings.secretAccessKey.reveal(),
      expiresInSeconds,
      now: issuedAt,
      ...(headers === undefined ? {} : { headers }),
      ...(query === undefined ? {} : { query }),
    });
    return `${endpoint.protocol}//${endpoint.host}${encodePath(path)}?${signed}`;
  };

  return Object.freeze({
    bucket: settings.bucket,
    signUpload(input: SignUploadInput): SignedUpload {
      if (
        !isObjectKey(input.key) ||
        !isContentType(input.contentType) ||
        !isSizeBytes(input.contentLength)
      ) {
        throw new TypeError(
          'signUpload: needs a valid key, a type/subtype content type and a positive size',
        );
      }
      const ttl = lifetime(input.expiresInSeconds);
      const issuedAt = now();
      const headers = {
        'content-type': input.contentType,
        'content-length': String(input.contentLength),
      };
      return Object.freeze({
        method: 'PUT',
        url: new SecretValue(sign('PUT', input.key, ttl, issuedAt, headers)),
        headers: Object.freeze(headers),
        expiresAt: new Date(issuedAt.getTime() + ttl * 1000),
      });
    },
    signRead(input: SignReadInput): SignedRead {
      if (!isObjectKey(input.key)) throw new TypeError('signRead: needs a valid key');
      const disposition: unknown = input.disposition ?? 'inline'; // a JavaScript caller is not type-checked
      if (disposition !== 'inline' && disposition !== 'attachment') {
        throw new TypeError('signRead: disposition must be "inline" or "attachment"');
      }
      const ttl = lifetime(input.expiresInSeconds);
      const issuedAt = now();
      return Object.freeze({
        method: 'GET',
        url: new SecretValue(
          sign('GET', input.key, ttl, issuedAt, undefined, {
            'response-content-disposition': disposition,
          }),
        ),
        expiresAt: new Date(issuedAt.getTime() + ttl * 1000),
      });
    },
    // A HEAD is a read: cancelled or not, it changes nothing, so it needs nothing of the call context.
    async inspect(key: string): Promise<StoredObject> {
      if (!isObjectKey(key)) throw new TypeError('inspect: needs a valid key');
      const url = sign('HEAD', key, Math.min(60, settings.signedUrlTtlSeconds), now());
      let response: Response;
      try {
        response = await http(url, { method: 'HEAD', redirect: 'error' });
      } catch (cause) {
        throw providerFailure(PROVIDER_UNAVAILABLE, {
          provider: PROVIDER,
          operation: 'inspect',
          cause,
        });
      }
      if (response.status === 404) return Object.freeze({ exists: false });
      if (response.status === 401 || response.status === 403) {
        throw providerFailure(PROVIDER_REJECTED, { provider: PROVIDER, operation: 'inspect' });
      }
      if (response.status === 429 || response.status >= 500) {
        throw providerFailure(PROVIDER_UNAVAILABLE, { provider: PROVIDER, operation: 'inspect' });
      }
      const length = Number(response.headers.get('content-length'));
      if (response.status !== 200 || !Number.isSafeInteger(length) || length < 0) {
        throw providerFailure(PROVIDER_INVALID_RESPONSE, {
          provider: PROVIDER,
          operation: 'inspect',
        });
      }
      return Object.freeze({
        exists: true,
        sizeBytes: length,
        contentType: response.headers.get('content-type') ?? undefined,
        etag: response.headers.get('etag') ?? undefined,
      });
    },
  });
}

/** The request path as sent: each segment encoded as Signature Version 4 encodes it. */
function encodePath(path: string): string {
  return path
    .split('/')
    .map((segment) =>
      encodeURIComponent(segment).replace(
        /[!'()*]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join('/');
}
