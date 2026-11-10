import { SecretValue } from '@fixora/platform-config';

import { isObjectKey } from './keys.js';
import { isContentType, isSizeBytes } from './metadata.js';
import type {
  ObjectStore,
  SignReadInput,
  SignUploadInput,
  SignedRead,
  SignedUpload,
  StoredObject,
} from './store.js';

/**
 * Test-only (lint forbids this entry outside test files). An in-memory `ObjectStore`: links are
 * `memory://` placeholders, `put` stands in for a client's upload and `remove` for a deletion, so an
 * owning domain's tests can run the whole request, upload, verify flow without a bucket.
 */
export interface MemoryObjectStore extends ObjectStore {
  put(key: string, object: { readonly contentType: string; readonly sizeBytes: number }): void;
  remove(key: string): void;
  /** The keys `delete` was asked to remove, in order, for assertions. */
  readonly deleted: () => readonly string[];
  /** Makes every later `delete` reject with `error`, or work again when `undefined`. */
  failDeletes(error: Error | undefined): void;
  /** The signed links issued, for assertions. */
  readonly issued: () => readonly { readonly method: 'PUT' | 'GET'; readonly key: string }[];
}

export function createMemoryObjectStore(
  options: {
    readonly bucket?: string;
    readonly ttlSeconds?: number;
    readonly now?: () => Date;
  } = {},
): MemoryObjectStore {
  const bucket = options.bucket ?? 'memory-bucket';
  const ttlSeconds = options.ttlSeconds ?? 300;
  const now = options.now ?? ((): Date => new Date());
  const objects = new Map<string, { contentType: string; sizeBytes: number }>();
  const issued: { method: 'PUT' | 'GET'; key: string }[] = [];
  const deleted: string[] = [];
  let deleteFailure: Error | undefined;
  const expiry = (requested: number | undefined): Date => {
    const ttl = requested ?? ttlSeconds;
    if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > ttlSeconds) {
      throw new TypeError('expiresInSeconds is outside 1 to the configured lifetime');
    }
    return new Date(now().getTime() + ttl * 1000);
  };
  return Object.freeze({
    bucket,
    issued: () => [...issued],
    deleted: () => [...deleted],
    failDeletes(error: Error | undefined): void {
      deleteFailure = error;
    },
    delete(key: string): Promise<void> {
      if (!isObjectKey(key)) return Promise.reject(new TypeError('delete: needs a valid key'));
      if (deleteFailure !== undefined) return Promise.reject(deleteFailure);
      // idempotent, as R2 is: an absent object is success
      objects.delete(key);
      deleted.push(key);
      return Promise.resolve();
    },
    put(key: string, object: { readonly contentType: string; readonly sizeBytes: number }): void {
      if (!isObjectKey(key)) throw new TypeError('put: needs a valid key');
      // as R2 does under the signed if-none-match: an existing object is never overwritten
      if (objects.has(key)) throw new Error('put: an object already exists under this key');
      objects.set(key, { contentType: object.contentType, sizeBytes: object.sizeBytes });
    },
    remove(key: string): void {
      objects.delete(key);
    },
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
      const expiresAt = expiry(input.expiresInSeconds);
      issued.push({ method: 'PUT', key: input.key });
      return Object.freeze({
        method: 'PUT',
        url: new SecretValue(`memory://${bucket}/${input.key}?upload`),
        headers: Object.freeze({
          'content-type': input.contentType,
          'content-length': String(input.contentLength),
          'if-none-match': '*',
        }),
        expiresAt,
      });
    },
    signRead(input: SignReadInput): SignedRead {
      if (!isObjectKey(input.key)) throw new TypeError('signRead: needs a valid key');
      const disposition: unknown = input.disposition ?? 'inline';
      if (disposition !== 'inline' && disposition !== 'attachment') {
        throw new TypeError('signRead: disposition must be "inline" or "attachment"');
      }
      const expiresAt = expiry(input.expiresInSeconds);
      issued.push({ method: 'GET', key: input.key });
      return Object.freeze({
        method: 'GET',
        url: new SecretValue(`memory://${bucket}/${input.key}?read`),
        expiresAt,
      });
    },
    inspect(key: string): Promise<StoredObject> {
      if (!isObjectKey(key)) return Promise.reject(new TypeError('inspect: needs a valid key'));
      const object = objects.get(key);
      return Promise.resolve(
        object === undefined
          ? Object.freeze({ exists: false })
          : Object.freeze({
              exists: true,
              sizeBytes: object.sizeBytes,
              contentType: object.contentType,
              etag: undefined,
            }),
      );
    },
  });
}
