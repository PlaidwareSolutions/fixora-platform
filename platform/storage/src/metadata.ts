import { isRecord } from '@fixora/shared-types';

import { isObjectKey } from './keys.js';

/** Data classification (Data Architecture section 9); sensitive media and credentials are RESTRICTED. */
export const DATA_CLASSIFICATIONS = Object.freeze([
  'PUBLIC',
  'INTERNAL',
  'CONFIDENTIAL',
  'RESTRICTED',
] as const);
export type DataClassification = (typeof DATA_CLASSIFICATIONS)[number];

/**
 * The metadata of one stored object (FIX-DATA-004, decision D2; Data Architecture section 17), as the
 * owning domain stores it in its own schema. `verified_at` is null until `verifyUpload` has confirmed
 * the object: an issued upload link is not an upload (Constitution section 23). `retention_policy`,
 * `deletion_status` and `processing_status` are the owning domain's vocabulary; no value is chosen
 * here (FD-14 governs retention).
 */
export interface ObjectMetadata {
  readonly asset_id: string;
  readonly owner_domain: string;
  readonly owner_entity_type: string;
  readonly owner_entity_id: string;
  readonly bucket: string;
  readonly object_key: string;
  readonly content_type: string;
  readonly size_bytes: number;
  readonly checksum: string | null;
  readonly classification: DataClassification;
  readonly retention_policy: string;
  readonly deletion_status: string;
  readonly uploaded_by: string;
  readonly uploaded_at: string | null;
  readonly verified_at: string | null;
  readonly processing_status: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LABEL = /^[a-z][a-z0-9_-]{0,63}$/;
const CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;
const CONTROL = /\p{Cc}/u;
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim() !== '' && value.length <= max && !CONTROL.test(value);
const timestamp = (value: unknown): value is string | null =>
  value === null || (typeof value === 'string' && !Number.isNaN(Date.parse(value)));

/** A media type as a key signs it: `type/subtype`, lower case, no parameters. */
export function isContentType(value: unknown): value is string {
  return typeof value === 'string' && CONTENT_TYPE.test(value);
}

/** A size in bytes: a positive safe integer. */
export function isSizeBytes(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/**
 * Reads a metadata record into a frozen copy of exactly the contract's fields, or `undefined` when any
 * field is missing or outside its bounds. Never throws.
 */
export function readObjectMetadata(value: unknown): ObjectMetadata | undefined {
  if (!isRecord(value)) return undefined;
  const v = value;
  const ok =
    typeof v.asset_id === 'string' &&
    UUID.test(v.asset_id) &&
    typeof v.owner_domain === 'string' &&
    LABEL.test(v.owner_domain) &&
    typeof v.owner_entity_type === 'string' &&
    LABEL.test(v.owner_entity_type) &&
    text(v.owner_entity_id, 256) &&
    text(v.bucket, 63) &&
    isObjectKey(v.object_key) &&
    isContentType(v.content_type) &&
    isSizeBytes(v.size_bytes) &&
    (v.checksum === null || text(v.checksum, 256)) &&
    DATA_CLASSIFICATIONS.some((c) => c === v.classification) &&
    text(v.retention_policy, 64) &&
    text(v.deletion_status, 64) &&
    text(v.uploaded_by, 256) &&
    timestamp(v.uploaded_at) &&
    timestamp(v.verified_at) &&
    text(v.processing_status, 64);
  if (!ok) return undefined;
  return Object.freeze({
    asset_id: v.asset_id,
    owner_domain: v.owner_domain,
    owner_entity_type: v.owner_entity_type,
    owner_entity_id: v.owner_entity_id,
    bucket: v.bucket,
    object_key: v.object_key,
    content_type: v.content_type,
    size_bytes: v.size_bytes,
    checksum: v.checksum,
    classification: v.classification,
    retention_policy: v.retention_policy,
    deletion_status: v.deletion_status,
    uploaded_by: v.uploaded_by,
    uploaded_at: v.uploaded_at,
    verified_at: v.verified_at,
    processing_status: v.processing_status,
  } as ObjectMetadata);
}
