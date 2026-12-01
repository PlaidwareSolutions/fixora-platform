import { type PermissionDefinition, definePermission } from '@fixora/platform-auth';

/**
 * The Trust & Risk permissions (FIX-RISK-002 decision D3; ADR-0010 PE-18; ADR-0012 R11, R12, R16,
 * R17): one per administrator-facing command and query, the three catalogue reads sharing
 * `policy-version.read`. Each is declared once here with `definePermission` (owner `trust-risk`);
 * a command or query descriptor names its permission and, through `resource(input)`, the resource
 * the FIX-RISK-005 route authorizes, because domain code never holds the `Authorizer` (ADR-0011
 * S5). The facade operations (`EvaluatePolicy`, `GetRetentionHolds` through the facade) declare
 * none: their caller is another domain whose own route authorized its action. `PreviewPolicy`
 * declares `policy.preview` for its staff route (FIX-RISK-014 D-9, FIX-RISK-002 H-12); its facade
 * callers are not authorised on it.
 *
 * `definePermission` keeps only key, owner and description, so the resource type and the intended
 * holder of each key live in `PERMISSION_TABLE`, the table the requirement file's Authorization
 * section repeats and FIX-RISK-005 reads for the `identity.permissions` rows (hand-off H-9). A
 * permission whose resource does not exist yet (create, place) or that reads a catalogue has no
 * resource type: ADR-0012 R17 denies a resource-bound permission whose request names no resource.
 * The resource-type names follow the `identity.permissions.resource_type` grammar (underscores).
 * Listing `platform_admin` as the holder of the hold permissions does not decide who may place or
 * release a hold (FD-14 F-6).
 */

export const TRUST_RISK_PERMISSION_OWNER = 'trust-risk';

/** The resource types a Trust & Risk permission is bound to. */
export const TRUST_RISK_RESOURCE_TYPES = Object.freeze([
  'policy_version',
  'policy_decision',
  'retention_hold',
  'eligibility_block',
] as const);

export type TrustRiskResourceType = (typeof TRUST_RISK_RESOURCE_TYPES)[number];

/** The role ADR-0012 R12 names as the intended holder of every administration permission. */
export const INTENDED_HOLDER = 'platform_admin';

function declare(key: string, description: string): PermissionDefinition {
  return definePermission({ key, owner: TRUST_RISK_PERMISSION_OWNER, description });
}

export const POLICY_VERSION_CREATE = declare(
  'policy-version.create',
  'Create a DRAFT policy version of a declared policy (CreatePolicyVersion).',
);
export const POLICY_VERSION_VALIDATE = declare(
  'policy-version.validate',
  'Validate a DRAFT policy version against its code definition (ValidatePolicyVersion).',
);
export const POLICY_VERSION_APPROVE = declare(
  'policy-version.approve',
  'Approve a VALIDATED policy version, separately from its author (ApprovePolicyVersion).',
);
export const POLICY_VERSION_ACTIVATE = declare(
  'policy-version.activate',
  'Activate an APPROVED policy version for an effective window (ActivatePolicyVersion).',
);
export const POLICY_VERSION_RETIRE = declare(
  'policy-version.retire',
  'Retire an ACTIVE policy version, or abandon one that was never ACTIVE (RetirePolicyVersion).',
);
export const POLICY_VERSION_READ = declare(
  'policy-version.read',
  'Read the policy catalogue: the effective version, the policies and their versions (GetEffectivePolicy, ListPolicies, ListPolicyVersions).',
);
export const POLICY_DECISION_READ = declare(
  'policy-decision.read',
  'Read one recorded policy decision (GetPolicyDecision).',
);
export const POLICY_PREVIEW = declare(
  'policy.preview',
  'Preview the evaluation of a declared policy for a subject, scope and context, without recording a decision (PreviewPolicy).',
);
export const RETENTION_HOLD_PLACE = declare(
  'retention-hold.place',
  'Place a legal or claim retention hold on a subject, with a reason (PlaceRetentionHold).',
);
export const RETENTION_HOLD_RELEASE = declare(
  'retention-hold.release',
  'Release an ACTIVE retention hold, with a reason (ReleaseRetentionHold).',
);
export const RETENTION_HOLD_READ = declare(
  'retention-hold.read',
  'Read whether a subject is held and its ACTIVE holds (GetRetentionHolds).',
);

export const RISK_FINDING_READ = declare(
  'risk.finding.read',
  'Read the risk queue: the findings waiting for a person, without any case content (ListRiskQueue).',
);
export const RISK_FINDING_RECORD = declare(
  'risk.finding.record',
  'Record a risk finding by hand, as an authorised reviewer (RecordRiskFinding); the Diagnosis safety escalation consumer records its own as a registered system actor.',
);

export const ELIGIBILITY_BLOCK_CREATE = declare(
  'risk.eligibility-block.create',
  'Create an eligibility block on a technician or a contractor by hand, with a closed reason code (CreateEligibilityBlock); the credential expiry consumer creates its own as a registered system actor.',
);
export const ELIGIBILITY_BLOCK_CLEAR = declare(
  'risk.eligibility-block.clear',
  'Clear an ACTIVE eligibility block, with a closed reason code (ClearEligibilityBlock); no system actor clears a block.',
);
export const ELIGIBILITY_BLOCK_READ = declare(
  'risk.eligibility-block.read',
  'Read the eligibility blocks of one subject, without any cause or operation identifier (GetEligibilityBlocks).',
);

export const MANUAL_OVERRIDE_CREATE = declare(
  'risk.manual-override.create',
  'Override an eligibility outcome with a full record: clear an eligibility block, or record the authority for a suspended technician to return (CreateManualOverride); needs a sign-in within 15 minutes and never a person acting for the contractor concerned.',
);
export const MANUAL_OVERRIDE_READ = declare(
  'risk.manual-override.read',
  'Read the overrides recorded for one subject, without their reason text (GetOverrideHistory).',
);

export const INCIDENT_OPEN = declare(
  'risk.incident.open',
  'Open an incident on a work order, from the approved reason list (OpenIncident); staff only, nothing opens one automatically and no consequence follows (OD-W5-14).',
);
export const INCIDENT_READ = declare(
  'risk.incident.read',
  'Read one incident, or the incidents of one work order, without the operation identifier or the opener (GetIncident, ListIncidents).',
);

export const COMPLAINT_OPEN = declare(
  'risk.complaint.open',
  'Open a complaint about a work order, its technician or its contractor, from the approved category list (OpenComplaint); staff only, and no consequence follows (OD-W6-15).',
);
export const COMPLAINT_ADVANCE = declare(
  'risk.complaint.advance',
  'Move a complaint one step along its state machine: triage, investigate, propose a resolution, resolve, close (TriageComplaint, StartComplaintInvestigation, ProposeComplaintResolution, ResolveComplaint, CloseComplaint); staff only, and no consequence follows.',
);
export const COMPLAINT_READ = declare(
  'risk.complaint.read',
  'Read one complaint, or the complaints of one work order, without the operation identifier or any actor (GetComplaint, ListComplaints).',
);

export const CLAIM_OPEN = declare(
  'risk.claim.open',
  'Open a claim on a work order, optionally naming an incident of it (OpenClaim); staff only, nothing opens one automatically (OD-W6-16).',
);
export const CLAIM_PROGRESS = declare(
  'risk.claim.progress',
  'Move a claim along its state machine other than deciding it: record an evidence reference, submit it for review, start its remediation, close it, or withdraw a claim opened in error (RecordClaimEvidence, SubmitClaimForReview, StartClaimRemediation, CloseClaim, WithdrawClaim).',
);
export const CLAIM_DECIDE = declare(
  'risk.claim.decide',
  'Decide a claim in review with an outcome from the approved list, never a claim the same person opened (DecideClaim).',
);
export const CLAIM_READ = declare(
  'risk.claim.read',
  'Read one claim with its evidence references and steps, or the claims of one work order or one state, without operation identifiers or actors (GetClaim, ListClaims).',
);

export const FRAUD_SIGNAL_READ = declare(
  'risk.fraud-signal.read',
  'Read the fraud signals of one work order: the closed kind, the payment and source event identifiers and the instant (GetFraudSignals); record only, nothing follows a signal (OD-W6-22).',
);

/** One row of the Authorization table (requirement step 2; ADR-0012 R11). */
export interface PermissionTableRow {
  readonly permission: PermissionDefinition;
  readonly key: string;
  /** `null` where the permission names no existing resource (R17). */
  readonly resourceType: TrustRiskResourceType | null;
  readonly holder: typeof INTENDED_HOLDER;
  /** The commands and queries that declare it. */
  readonly operations: readonly string[];
}

function row(
  permission: PermissionDefinition,
  resourceType: TrustRiskResourceType | null,
  operations: readonly string[],
): PermissionTableRow {
  return Object.freeze({
    permission,
    key: permission.key,
    resourceType,
    holder: INTENDED_HOLDER,
    operations: Object.freeze([...operations]),
  });
}

/** The twenty-eight Trust & Risk permissions, their resource types, holder and operations. */
export const PERMISSION_TABLE: readonly PermissionTableRow[] = Object.freeze([
  row(POLICY_VERSION_CREATE, null, ['CreatePolicyVersion']),
  row(POLICY_VERSION_VALIDATE, 'policy_version', ['ValidatePolicyVersion']),
  row(POLICY_VERSION_APPROVE, 'policy_version', ['ApprovePolicyVersion']),
  row(POLICY_VERSION_ACTIVATE, 'policy_version', ['ActivatePolicyVersion']),
  row(POLICY_VERSION_RETIRE, 'policy_version', ['RetirePolicyVersion']),
  row(POLICY_VERSION_READ, null, ['GetEffectivePolicy', 'ListPolicies', 'ListPolicyVersions']),
  row(POLICY_DECISION_READ, 'policy_decision', ['GetPolicyDecision']),
  // FIX-RISK-014 D-9
  row(POLICY_PREVIEW, null, ['PreviewPolicy']),
  row(RETENTION_HOLD_PLACE, null, ['PlaceRetentionHold']),
  row(RETENTION_HOLD_RELEASE, 'retention_hold', ['ReleaseRetentionHold']),
  row(RETENTION_HOLD_READ, null, ['GetRetentionHolds']),
  row(RISK_FINDING_READ, null, ['ListRiskQueue']),
  row(RISK_FINDING_RECORD, null, ['RecordRiskFinding']),
  row(ELIGIBILITY_BLOCK_CREATE, null, ['CreateEligibilityBlock']),
  row(ELIGIBILITY_BLOCK_CLEAR, 'eligibility_block', ['ClearEligibilityBlock']),
  row(ELIGIBILITY_BLOCK_READ, null, ['GetEligibilityBlocks']),
  row(MANUAL_OVERRIDE_CREATE, null, ['CreateManualOverride', 'GetEligibilityBlockSubject']),
  row(MANUAL_OVERRIDE_READ, null, ['GetOverrideHistory']),
  row(INCIDENT_OPEN, null, ['OpenIncident']),
  row(INCIDENT_READ, null, ['GetIncident', 'ListIncidents']),
  row(COMPLAINT_OPEN, null, ['OpenComplaint']),
  row(COMPLAINT_ADVANCE, null, [
    'TriageComplaint',
    'StartComplaintInvestigation',
    'ProposeComplaintResolution',
    'ResolveComplaint',
    'CloseComplaint',
  ]),
  row(COMPLAINT_READ, null, ['GetComplaint', 'ListComplaints']),
  row(CLAIM_OPEN, null, ['OpenClaim']),
  row(CLAIM_PROGRESS, null, [
    'RecordClaimEvidence',
    'SubmitClaimForReview',
    'StartClaimRemediation',
    'CloseClaim',
    // founder round 25 (OD-RISK-009-04); lead ruling OQ-WD-1: no new key
    'WithdrawClaim',
  ]),
  row(CLAIM_DECIDE, null, ['DecideClaim']),
  row(CLAIM_READ, null, ['GetClaim', 'ListClaims']),
  // FIX-RISK-011 D-9
  row(FRAUD_SIGNAL_READ, null, ['GetFraudSignals']),
]);

/** Every Trust & Risk permission, for a composition root's permission catalogue. */
export const TRUST_RISK_PERMISSIONS: readonly PermissionDefinition[] = Object.freeze(
  PERMISSION_TABLE.map((entry) => entry.permission),
);
