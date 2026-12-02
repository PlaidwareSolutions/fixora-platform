import type { ClaimStatus, EvidenceKind } from '../../lib/claims/claim-api';

/** Plain readings of the claim states and evidence kinds (functional text, not for release). */
export const CLAIM_STATUS: Readonly<Record<ClaimStatus, string>> = Object.freeze({
  OPEN: 'Open',
  EVIDENCE_GATHERING: 'Gathering evidence',
  REVIEW: 'In review',
  DECISION: 'Decided',
  REMEDIATION: 'In its remediation step',
  CLOSED: 'Closed',
});

export const EVIDENCE_KIND: Readonly<Record<EvidenceKind, string>> = Object.freeze({
  WORK_ORDER: 'Work order',
  INCIDENT: 'Incident',
});
