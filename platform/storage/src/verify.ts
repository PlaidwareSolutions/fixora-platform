import type { ProviderCallContext } from '@fixora/platform-adapters';
import { isRecord } from '@fixora/shared-types';

import { isObjectKey } from './keys.js';
import { isContentType, isSizeBytes } from './metadata.js';
import type { ObjectStore } from './store.js';

export interface ExpectedUpload {
  readonly key: string;
  readonly contentType: string;
  readonly sizeBytes: number;
}

export type UploadVerification =
  | { readonly outcome: 'verified'; readonly etag: string | undefined }
  | { readonly outcome: 'missing' }
  | { readonly outcome: 'mismatch'; readonly fields: readonly ('size_bytes' | 'content_type')[] };

/**
 * Server verification of a client's upload (FIX-DATA-004, decision D7; AC-01): inspects the stored
 * object and compares it with the metadata. `verified` only when the object is present with the same
 * size and media type, with the provider's entity tag for the domain to record as the version it
 * verified; `missing` or `mismatch` otherwise, for the owning domain to keep the row
 * unverified or reject it. A provider that cannot answer is the store's `PROVIDER_*` failure, which
 * propagates: an ambiguous outcome is never verified (Constitution section 23).
 */
export async function verifyUpload(
  store: ObjectStore,
  expected: ExpectedUpload,
  context: ProviderCallContext,
): Promise<UploadVerification> {
  if (!isRecord(store) || typeof store.inspect !== 'function') {
    throw new TypeError('verifyUpload: store must be an ObjectStore');
  }
  if (
    !isRecord(expected) ||
    !isObjectKey(expected.key) ||
    !isContentType(expected.contentType) ||
    !isSizeBytes(expected.sizeBytes)
  ) {
    throw new TypeError(
      'verifyUpload: expected must be { key, contentType, sizeBytes } within the bounds',
    );
  }
  const stored = await store.inspect(expected.key, context);
  if (!stored.exists) return Object.freeze({ outcome: 'missing' });
  const fields: ('size_bytes' | 'content_type')[] = [];
  if (stored.sizeBytes !== expected.sizeBytes) fields.push('size_bytes');
  const storedType = stored.contentType?.split(';')[0]?.trim().toLowerCase();
  if (storedType !== expected.contentType) fields.push('content_type');
  return fields.length === 0
    ? Object.freeze({ outcome: 'verified', etag: stored.etag })
    : Object.freeze({ outcome: 'mismatch', fields: Object.freeze(fields) });
}
