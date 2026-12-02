import type { ClaimStatus } from './claim-api';

/**
 * What the claim workbench offers in each state (FIX-OPSW-009 D-4): a presentation copy of the Trust
 * & Risk claim chain (`domains/trust-risk/src/domain/aggregates/claim.ts`: one chain, evidence in
 * `OPEN` and `EVIDENCE_GATHERING`, a withdrawal from those two straight to `CLOSED`). `offer.test.ts`
 * ties it to the domain's own functions. The server decides every command; this only spares the
 * person refusals the state already states.
 */
export type ClaimAction = 'evidence' | 'review' | 'decide' | 'remediation' | 'close' | 'withdraw';

const OFFER: Readonly<Record<ClaimStatus, readonly ClaimAction[]>> = Object.freeze({
  OPEN: Object.freeze(['evidence', 'withdraw'] as const),
  EVIDENCE_GATHERING: Object.freeze(['evidence', 'review', 'withdraw'] as const),
  REVIEW: Object.freeze(['decide'] as const),
  DECISION: Object.freeze(['remediation'] as const),
  REMEDIATION: Object.freeze(['close'] as const),
  CLOSED: Object.freeze([] as const),
});

export const claimOffer = (status: ClaimStatus): readonly ClaimAction[] => OFFER[status];

/** The state each step moves a claim to (the withdrawal and the decision named apart). */
export const STEP_TARGET: Readonly<Record<ClaimAction, ClaimStatus>> = Object.freeze({
  evidence: 'EVIDENCE_GATHERING',
  review: 'REVIEW',
  decide: 'DECISION',
  remediation: 'REMEDIATION',
  close: 'CLOSED',
  withdraw: 'CLOSED',
});

/** A claim that is not closed holds the payout of its work order (OD-W6-16 placeholder, D-6). */
export const holdsPayout = (status: ClaimStatus): boolean => status !== 'CLOSED';
