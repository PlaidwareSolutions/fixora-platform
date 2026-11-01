/**
 * Object keys (FIX-DATA-004, decision D6): the owning domain's prefix (Data Architecture section 16,
 * for example `work-orders/<id>/before`) and a UUID asset id. A key never carries a filename or a
 * client-chosen path, and it is never authorisation: access is decided on the owning domain's
 * metadata before any link is signed.
 */
export const KEY_SEGMENT_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
export const MAX_OBJECT_KEY_LENGTH = 512;
/** A lower-case UUID: an asset id, in a key and in its metadata. */
export const ASSET_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Whether a value is a key this package signs: segments in the grammar, no `.` or `..`, bounded. */
export function isObjectKey(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_OBJECT_KEY_LENGTH) {
    return false;
  }
  return value
    .split('/')
    .every((segment) => KEY_SEGMENT_PATTERN.test(segment) && segment !== '.' && segment !== '..');
}

/** `<prefix>/<assetId>`; a `TypeError` for a prefix outside the grammar or an id that is not a lower-case UUID. */
export function objectKey(prefix: string, assetId: string): string {
  if (typeof assetId !== 'string' || !ASSET_ID_PATTERN.test(assetId)) {
    throw new TypeError('objectKey: assetId must be a lower-case UUID');
  }
  const key = `${prefix}/${assetId}`;
  if (typeof prefix !== 'string' || prefix === '' || !isObjectKey(key)) {
    throw new TypeError(
      'objectKey: prefix must be "/"-separated segments of lower-case letters, digits, ".", "_" or "-", without "." or ".." segments',
    );
  }
  return key;
}
