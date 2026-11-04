import { isUuid } from './checks.js';
import { type MediaObjectClass, isMediaObjectClass } from './vocabulary.js';

/**
 * The private R2 object key of a diagnostic media asset (Data Architecture section 16, FIX-DATA-004
 * D6): `diagnostics/{diagnostic_case_id}/{original|frames|audio|processed}/{asset_id}`. A key never
 * carries a file name or a client-chosen path, and it is never authorisation: access is decided on
 * the `media_assets` row (Data Architecture section 17). Migration `0021` checks the same shape.
 */
export function mediaObjectKey(
  diagnosticCaseId: string,
  objectClass: MediaObjectClass,
  assetId: string,
): string {
  if (!isUuid(diagnosticCaseId))
    throw new TypeError('mediaObjectKey: diagnosticCaseId must be a lowercase uuid');
  if (!isMediaObjectClass(objectClass)) throw new TypeError('mediaObjectKey: unknown object class');
  if (!isUuid(assetId)) throw new TypeError('mediaObjectKey: assetId must be a lowercase uuid');
  return `diagnostics/${diagnosticCaseId}/${objectClass}/${assetId}`;
}
