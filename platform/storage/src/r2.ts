import {
  PROVIDER_INVALID_RESPONSE,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
  type ProviderCallContext,
  providerFailure,
} from '@fixora/platform-adapters';
import { SecretValue } from '@fixora/platform-config';

import { MAX_SIGNED_URL_TTL_SECONDS, type StorageSettings } from './config.js';
import { isObjectKey } from './keys.js';
import { isContentType, isSizeBytes } from './metadata.js';
import { presignQuery, uriEncode } from './sigv4.js';
import type {
  ListableObjectStore,
  SignReadInput,
  SignUploadInput,
  SignedRead,
  SignedUpload,
  StoredObject,
} from './store.js';

const PROVIDER = 'r2';
const REGION = 'auto';
const SERVICE = 's3';
/** The lifetime of the internal `HEAD` link `inspect` uses at once and never hands out. */
const INSPECT_LINK_SECONDS = 60;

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
 * The origin of the R2 S3 endpoint of an account (`https://<account>.r2.cloudflarestorage.com`), the
 * one `createR2ObjectStore` signs for by default. A reader of signed links (the AI worker's media
 * toolkit, FIX-DIAG-009) refuses a link of any other origin.
 */
export function r2EndpointOrigin(accountId: string): string {
  if (typeof accountId !== 'string' || !/^[0-9a-f]{32}$/.test(accountId)) {
    throw new TypeError('r2EndpointOrigin: accountId must be a 32-character lower-case hex id');
  }
  return `https://${accountId}.r2.cloudflarestorage.com`;
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return typeof AbortSignal !== 'undefined' && value instanceof AbortSignal;
}

/**
 * The Cloudflare R2 adapter of `ObjectStore` (FIX-DATA-004, decisions D3 to D7): Signature Version 4
 * links on `node:crypto` against R2's S3-compatible endpoint, path-style (`/<bucket>/<key>`), region
 * `auto`. It imports no SDK. Its failures are the FIX-PLAT-008 `PROVIDER_*` codes, provider `r2`;
 * nothing it raises carries a link, a key or a credential.
 */
export function createR2ObjectStore(options: R2ObjectStoreOptions): ListableObjectStore {
  const { settings } = options;
  const ttlCap = settings.signedUrlTtlSeconds;
  if (!Number.isSafeInteger(ttlCap) || ttlCap < 1 || ttlCap > MAX_SIGNED_URL_TTL_SECONDS) {
    throw new TypeError(
      `createR2ObjectStore: signedUrlTtlSeconds must be an integer from 1 to ${String(MAX_SIGNED_URL_TTL_SECONDS)}`,
    );
  }
  const endpoint = new URL(options.endpoint ?? r2EndpointOrigin(settings.accountId));
  const now = options.now ?? ((): Date => new Date());
  const http = options.fetch ?? fetch;

  const lifetime = (requested: number | undefined): number => {
    if (requested === undefined) return ttlCap;
    if (!Number.isSafeInteger(requested) || requested < 1 || requested > ttlCap) {
      throw new TypeError(
        `expiresInSeconds must be an integer from 1 to the configured ${String(ttlCap)}`,
      );
    }
    return requested;
  };

  const sign = (
    method: 'GET' | 'PUT' | 'HEAD' | 'DELETE',
    /** Absent: the bucket itself, for a list. */
    key: string | undefined,
    expiresInSeconds: number,
    issuedAt: Date,
    headers?: Record<string, string>,
    query?: Record<string, string>,
  ): string => {
    const path = `${endpoint.pathname.replace(/\/$/, '')}/${settings.bucket}${key === undefined ? '' : `/${key}`}`;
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
    // the path is sent exactly as it was signed
    return `${endpoint.protocol}//${endpoint.host}${uriEncode(path, false)}?${signed}`;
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
      // `if-none-match: *` makes R2 refuse to overwrite an existing object: once an upload has
      // landed (and been verified), the same link cannot replace it before it expires.
      const headers = {
        'content-type': input.contentType,
        'content-length': String(input.contentLength),
        'if-none-match': '*',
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
    async inspect(key: string, context: ProviderCallContext): Promise<StoredObject> {
      if (!isObjectKey(key)) throw new TypeError('inspect: needs a valid key');
      // A HEAD is a read: cancelled before or during the request, nothing changed, so it is
      // unavailable (retryable), never an unknown outcome. The cancellation aborts the request when it
      // is an AbortSignal, so a stalled provider never outlives the caller.
      const cancellation = context.cancellation;
      if (cancellation.aborted) {
        throw providerFailure(PROVIDER_UNAVAILABLE, { provider: PROVIDER, operation: 'inspect' });
      }
      const url = sign('HEAD', key, Math.min(INSPECT_LINK_SECONDS, ttlCap), now());
      let response: Response;
      try {
        response = await http(url, {
          method: 'HEAD',
          // Uncompressed: Cloudflare compresses an answer the client accepts compressed and then
          // drops Content-Length, which inspect needs (found against R2 by FIX-DEP-005).
          headers: { 'accept-encoding': 'identity' },
          redirect: 'error',
          ...(isAbortSignal(cancellation) ? { signal: cancellation } : {}),
        });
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
      const declared = response.headers.get('content-length');
      const length = declared === null || !/^\d+$/.test(declared) ? Number.NaN : Number(declared);
      if (response.status !== 200 || !Number.isSafeInteger(length)) {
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
    async delete(key: string, context: ProviderCallContext): Promise<void> {
      if (!isObjectKey(key)) throw new TypeError('delete: needs a valid key');
      // Cancelled before the request: nothing was sent, so the provider did not act.
      const cancellation = context.cancellation;
      if (cancellation.aborted) {
        throw providerFailure(PROVIDER_UNAVAILABLE, { provider: PROVIDER, operation: 'delete' });
      }
      const url = sign('DELETE', key, Math.min(INSPECT_LINK_SECONDS, ttlCap), now());
      let response: Response;
      try {
        response = await http(url, {
          method: 'DELETE',
          redirect: 'error',
          ...(isAbortSignal(cancellation) ? { signal: cancellation } : {}),
        });
      } catch (cause) {
        // a write that may have reached the provider: the outcome is unknown, never "not deleted"
        throw providerFailure(PROVIDER_OUTCOME_UNKNOWN, {
          provider: PROVIDER,
          operation: 'delete',
          cause,
        });
      }
      if (response.status === 401 || response.status === 403) {
        throw providerFailure(PROVIDER_REJECTED, { provider: PROVIDER, operation: 'delete' });
      }
      if (response.status === 429 || response.status >= 500) {
        throw providerFailure(PROVIDER_UNAVAILABLE, { provider: PROVIDER, operation: 'delete' });
      }
      // 204 (S3 and R2 answer it even for an absent key) and 404 both mean the object is gone
      if (response.status === 204 || response.status === 200 || response.status === 404) return;
      throw providerFailure(PROVIDER_INVALID_RESPONSE, { provider: PROVIDER, operation: 'delete' });
    },
    async list(prefix: string, context: ProviderCallContext): Promise<readonly string[]> {
      if (!isObjectKey(prefix)) throw new TypeError('list: needs a valid prefix');
      const cancellation = context.cancellation;
      if (cancellation.aborted) {
        throw providerFailure(PROVIDER_UNAVAILABLE, { provider: PROVIDER, operation: 'list' });
      }
      const invalid = () =>
        providerFailure(PROVIDER_INVALID_RESPONSE, { provider: PROVIDER, operation: 'list' });
      const under = `${prefix}/`;
      const url = sign('GET', undefined, Math.min(INSPECT_LINK_SECONDS, ttlCap), now(), undefined, {
        'list-type': '2',
        prefix: under,
      });
      let response: Response;
      let body: string;
      try {
        response = await http(url, {
          method: 'GET',
          redirect: 'error',
          ...(isAbortSignal(cancellation) ? { signal: cancellation } : {}),
        });
        body = await response.text();
      } catch (cause) {
        throw providerFailure(PROVIDER_UNAVAILABLE, {
          provider: PROVIDER,
          operation: 'list',
          cause,
        });
      }
      if (response.status === 401 || response.status === 403) {
        throw providerFailure(PROVIDER_REJECTED, { provider: PROVIDER, operation: 'list' });
      }
      if (response.status === 429 || response.status >= 500) {
        throw providerFailure(PROVIDER_UNAVAILABLE, { provider: PROVIDER, operation: 'list' });
      }
      // a key of this package holds no character that XML escapes, so the names are read as they stand;
      // an answer that is not a list, or does not count what it names, is never "nothing there"
      const count = /<KeyCount>(\d+)<\/KeyCount>/.exec(body)?.[1];
      const keys = [...body.matchAll(/<Key>([^<]*)<\/Key>/g)].map((match) => match[1]);
      if (
        response.status !== 200 ||
        !body.includes('<ListBucketResult') ||
        Number(count) !== keys.length ||
        !keys.every((key): key is string => isObjectKey(key) && key.startsWith(under))
      ) {
        throw invalid();
      }
      return Object.freeze(keys);
    },
  });
}
