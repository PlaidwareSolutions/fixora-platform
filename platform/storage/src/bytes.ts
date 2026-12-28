import {
  PROVIDER_INVALID_RESPONSE,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
  type ProviderCallContext,
  providerFailure,
} from '@fixora/platform-adapters';

import type { SecretValue } from '@fixora/platform-config';

import { isObjectKey } from './keys.js';
import type { ListableObjectStore } from './store.js';

/**
 * Server-side object bytes (FIX-ID-006 Part C, plan C8): the port a domain job uses to write an
 * object it generated (a privacy export section or bundle) and to read one back, beside the signed
 * links of `ObjectStore`. Additive, as `delete` was for FIX-DIAG-008. The key is a platform key
 * (`isObjectKey`); no key, link or byte reaches a log or an error.
 */
export interface ObjectBytesStore extends ListableObjectStore {
  /**
   * Writes the bytes under the key. An object that already exists under the key counts as written
   * (the signed `if-none-match` refuses an overwrite, and a retried writer must succeed). A write that
   * may have reached the provider and is unconfirmed is `PROVIDER_OUTCOME_UNKNOWN`.
   */
  write(
    key: string,
    object: { readonly bytes: Uint8Array; readonly contentType: string },
    context: ProviderCallContext,
  ): Promise<void>;
  /** The bytes under the key, or `undefined` when the object is absent. */
  read(key: string, context: ProviderCallContext): Promise<Uint8Array | undefined>;
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return typeof AbortSignal !== 'undefined' && value instanceof AbortSignal;
}

const PROVIDER = 'r2';

/**
 * Adds `write` and `read` to an `ObjectStore` by using its own signed links over `http` (the global
 * `fetch` by default; tests pass a stand-in). The store is unchanged; nothing is revealed beyond the
 * request the link names.
 */
export function withObjectBytes(
  store: ListableObjectStore,
  options: { readonly fetch?: typeof fetch } = {},
): ObjectBytesStore {
  const http = options.fetch ?? fetch;
  const wrapped: ObjectBytesStore = {
    bucket: store.bucket,
    signUpload: store.signUpload.bind(store),
    signRead: store.signRead.bind(store),
    inspect: store.inspect.bind(store),
    delete: store.delete.bind(store),
    list: store.list.bind(store),
    async write(key, object, context) {
      if (!isObjectKey(key)) throw new TypeError('write: needs a valid key');
      const cancellation = context.cancellation;
      if (cancellation.aborted) {
        throw providerFailure(PROVIDER_UNAVAILABLE, { provider: PROVIDER, operation: 'write' });
      }
      const signed = store.signUpload({
        key,
        contentType: object.contentType,
        contentLength: object.bytes.byteLength,
      });
      let response: Response;
      try {
        response = await http(signed.url.reveal(), {
          method: 'PUT',
          headers: { ...signed.headers },
          body: object.bytes,
          redirect: 'error',
          ...(isAbortSignal(cancellation) ? { signal: cancellation } : {}),
        });
      } catch (cause) {
        throw providerFailure(PROVIDER_OUTCOME_UNKNOWN, {
          provider: PROVIDER,
          operation: 'write',
          cause,
        });
      }
      if (response.status === 401 || response.status === 403) {
        throw providerFailure(PROVIDER_REJECTED, { provider: PROVIDER, operation: 'write' });
      }
      if (response.status === 429 || response.status >= 500) {
        throw providerFailure(PROVIDER_UNAVAILABLE, { provider: PROVIDER, operation: 'write' });
      }
      // 412: the object already exists (if-none-match), which a retried writer treats as written
      if (response.status === 200 || response.status === 201 || response.status === 412) return;
      throw providerFailure(PROVIDER_INVALID_RESPONSE, { provider: PROVIDER, operation: 'write' });
    },
    async read(key, context) {
      if (!isObjectKey(key)) throw new TypeError('read: needs a valid key');
      const cancellation = context.cancellation;
      if (cancellation.aborted) {
        throw providerFailure(PROVIDER_UNAVAILABLE, { provider: PROVIDER, operation: 'read' });
      }
      const signed = store.signRead({ key, expiresInSeconds: 60 });
      let response: Response;
      try {
        response = await http(signed.url.reveal(), {
          method: 'GET',
          headers: { 'accept-encoding': 'identity' },
          redirect: 'error',
          ...(isAbortSignal(cancellation) ? { signal: cancellation } : {}),
        });
      } catch (cause) {
        throw providerFailure(PROVIDER_UNAVAILABLE, {
          provider: PROVIDER,
          operation: 'read',
          cause,
        });
      }
      if (response.status === 404) return undefined;
      if (response.status === 401 || response.status === 403) {
        throw providerFailure(PROVIDER_REJECTED, { provider: PROVIDER, operation: 'read' });
      }
      if (response.status === 429 || response.status >= 500) {
        throw providerFailure(PROVIDER_UNAVAILABLE, { provider: PROVIDER, operation: 'read' });
      }
      if (response.status !== 200) {
        throw providerFailure(PROVIDER_INVALID_RESPONSE, { provider: PROVIDER, operation: 'read' });
      }
      return new Uint8Array(await response.arrayBuffer());
    },
  };
  return Object.freeze(wrapped);
}

/** The platform's one export-object key layout (FIX-ID-006 Part C, plan C2): shared so every domain agrees. */
export const PRIVACY_EXPORT_PREFIX = 'exports/privacy';
export const PRIVACY_EXPORT_BUNDLE = 'bundle.zip';

export function privacyExportKey(exportId: string, name: string): string {
  const key = `${PRIVACY_EXPORT_PREFIX}/${exportId}/${name}`;
  if (!isObjectKey(key) || !/^[0-9a-f-]{36}$/.test(exportId)) {
    throw new TypeError(
      'privacyExportKey: needs a lower-case uuid export id and a valid file name',
    );
  }
  return key;
}

/**
 * The narrow port the three export domains use (FIX-ID-006 Part C, plan C2): section and bundle
 * objects by export id and file name, over `privacyExportKey`. The domains never see a key, a bucket
 * or a link beyond the one short-lived signed read the requester is handed.
 */
export interface PrivacyExportStorage {
  write(
    exportId: string,
    name: string,
    object: { readonly bytes: Uint8Array; readonly contentType: string },
    context: ProviderCallContext,
  ): Promise<void>;
  read(
    exportId: string,
    name: string,
    context: ProviderCallContext,
  ): Promise<Uint8Array | undefined>;
  exists(exportId: string, name: string, context: ProviderCallContext): Promise<boolean>;
  /** The stored object's size in bytes, or `undefined` when absent (HIGH review: the size of what is stored, not of what was built). */
  size(exportId: string, name: string, context: ProviderCallContext): Promise<number | undefined>;
  /** A short-lived signed read (a download), as the store signs it. */
  signDownload(
    exportId: string,
    name: string,
    expiresInSeconds?: number,
  ): { readonly url: SecretValue; readonly expiresAt: Date };
  remove(exportId: string, name: string, context: ProviderCallContext): Promise<void>;
  /**
   * The names stored for the export, whichever version of the program wrote them (at most 1,000, see
   * `ListableObjectStore`).
   */
  names(exportId: string, context: ProviderCallContext): Promise<readonly string[]>;
}

export function createPrivacyExportStorage(store: ObjectBytesStore): PrivacyExportStorage {
  const port: PrivacyExportStorage = {
    write: (exportId, name, object, context) =>
      store.write(privacyExportKey(exportId, name), object, context),
    read: (exportId, name, context) => store.read(privacyExportKey(exportId, name), context),
    async exists(exportId, name, context) {
      return (await store.inspect(privacyExportKey(exportId, name), context)).exists;
    },
    async size(exportId, name, context) {
      const stored = await store.inspect(privacyExportKey(exportId, name), context);
      return stored.exists ? stored.sizeBytes : undefined;
    },
    signDownload(exportId, name, expiresInSeconds) {
      const signed = store.signRead({
        key: privacyExportKey(exportId, name),
        ...(expiresInSeconds === undefined ? {} : { expiresInSeconds }),
        disposition: 'attachment',
      });
      return { url: signed.url, expiresAt: signed.expiresAt };
    },
    remove: (exportId, name, context) => store.delete(privacyExportKey(exportId, name), context),
    async names(exportId, context) {
      const prefix = privacyExportKey(exportId, PRIVACY_EXPORT_BUNDLE).slice(
        0,
        -(PRIVACY_EXPORT_BUNDLE.length + 1),
      );
      const keys = await store.list(prefix, context);
      return keys.map((key) => key.slice(prefix.length + 1));
    },
  };
  return Object.freeze(port);
}
