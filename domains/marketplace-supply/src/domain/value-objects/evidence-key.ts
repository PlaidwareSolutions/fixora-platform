import { isUuid } from './checks.js';
import { type CredentialKind, isCredentialKind } from './vocabulary.js';

export interface CredentialHolder {
  readonly contractorId: string;
  readonly technicianId: string | null;
  readonly kind: CredentialKind;
}

/**
 * The private R2 object key of a credential's evidence (Data Architecture section 16, FIX-SUP-001
 * decision D-7): `technicians/{id}/credentials/{asset}`, `contractors/{id}/insurance/{asset}` or
 * `contractors/{id}/credentials/{asset}`. A key never carries a file name or a client-chosen path,
 * and it is never authorisation: access is decided on the `evidence_objects` row (section 17). The
 * guard trigger of migration `0029` requires the same shape from the credential row.
 */
export function evidenceObjectKey(holder: CredentialHolder, assetId: string): string {
  if (!isUuid(holder.contractorId)) {
    throw new TypeError('evidenceObjectKey: contractorId must be a lowercase uuid');
  }
  if (holder.technicianId !== null && !isUuid(holder.technicianId)) {
    throw new TypeError('evidenceObjectKey: technicianId must be a lowercase uuid or null');
  }
  if (!isCredentialKind(holder.kind)) throw new TypeError('evidenceObjectKey: unknown kind');
  if (!isUuid(assetId)) throw new TypeError('evidenceObjectKey: assetId must be a lowercase uuid');
  if (holder.technicianId !== null) {
    if (holder.kind === 'INSURANCE') {
      throw new TypeError('evidenceObjectKey: insurance is held by a contractor');
    }
    return `technicians/${holder.technicianId}/credentials/${assetId}`;
  }
  const folder = holder.kind === 'INSURANCE' ? 'insurance' : 'credentials';
  return `contractors/${holder.contractorId}/${folder}/${assetId}`;
}
