/**
 * FIX-VS-009, completion box 1: which suite proves each source of an Operations case from its real
 * producer (the case, the duplicate deliveries, a refused action), or which requirement the source
 * was handed on to. The keys must be exactly the consumers of the code's own list, `CASE_SIGNALS`
 * (`vs-009-sources.test.ts`), so a source added there without a proof here fails a test; each suite
 * checks at its end that the sources it took through every leg are the ones named for it here. A
 * notice, a safety case and a campaign run have no manual-action kind: their refused action is
 * Operations' own refusal of an undeclared kind. Test-only.
 */
export const VS_009_SUITES = Object.freeze({
  first: 'vs-009-operations-exceptions.integration.test.ts',
  others: 'vs-009-other-sources.integration.test.ts',
});

export type SourceProof =
  | { readonly provedBy: (typeof VS_009_SUITES)[keyof typeof VS_009_SUITES] }
  /** Out of scope of FIX-VS-009 ("Payment and claim exceptions"): the requirement that carries it. */
  | { readonly handedOnTo: 'FIX-OPSW-008' | 'FIX-OPSW-009' };

export const VS_009_SOURCES: Readonly<Record<string, SourceProof>> = Object.freeze({
  'operations.manual-dispatch-required': { provedBy: VS_009_SUITES.first },
  'operations.credential-rejected': { provedBy: VS_009_SUITES.first },
  'operations.notification-failed': { provedBy: VS_009_SUITES.first },
  'operations.credential-expired': { provedBy: VS_009_SUITES.others },
  'operations.safety-escalated': { provedBy: VS_009_SUITES.others },
  // G-OPS-004-9: a SAFETY case, so it is proved here and never handed on
  'operations.incident-opened': { provedBy: VS_009_SUITES.others },
  // G-FUL-002-1 step 3: a visit that staff ended after the work had started
  'operations.work-stopped-unfinished': { provedBy: VS_009_SUITES.others },
  'operations.work-completed-in-ended-visit': { provedBy: VS_009_SUITES.others },
  'operations.campaign-run-failed': { provedBy: VS_009_SUITES.others },
  'operations.payment-capture-failed': { handedOnTo: 'FIX-OPSW-008' },
  'operations.payout-failed': { handedOnTo: 'FIX-OPSW-008' },
  'operations.claim-opened': { handedOnTo: 'FIX-OPSW-009' },
  'operations.complaint-opened': { handedOnTo: 'FIX-OPSW-009' },
});

/** The consumers the named suite must prove, in order. */
export const sourcesProvedBy = (suite: string): string[] =>
  Object.entries(VS_009_SOURCES)
    .filter(([, proof]) => 'provedBy' in proof && proof.provedBy === suite)
    .map(([consumer]) => consumer)
    .sort();
