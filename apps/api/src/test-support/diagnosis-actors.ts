/**
 * Test support of the FIX-DIAG-005 suites: the actors of the Diagnosis authorization matrix, set up
 * as data on the real Customer & Identity `Authorizer` (never by role name, ADR-0012 R10), and the
 * fixtures that bring a case to the states the matrix and the safety tests need. Test-only:
 * excluded from the build.
 */
import { randomUUID } from 'node:crypto';

import type { AppError } from '@fixora/platform-errors';
import { systemActorId } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { noActiveVersionError } from '@fixora/platform-policy';
import type { Transaction } from '@fixora/platform-database';

import { createPropertyCall, grantHousehold, homeowner } from './home-api.js';
import { type IdentityApi, type Principal, activeUser } from './identity-api.js';

export type DiagnosisActorKind =
  'anonymous' | 'owner' | 'member' | 'stranger' | 'reviewer' | 'staff';

export interface DiagnosisActor {
  readonly kind: DiagnosisActorKind;
  readonly principal: Principal | undefined;
  readonly userId: string | undefined;
}

export interface DiagnosisActors {
  readonly actors: Readonly<Record<DiagnosisActorKind, DiagnosisActor>>;
  readonly householdId: string;
  readonly propertyId: string;
}

export const ALLOW_CHECK = Object.freeze({
  policyName: 'diagnosis.safety-check',
  policyVersion: 'v1',
  outcome: 'allow',
  reasonCodes: ['NO_REVIEW_REQUIRED_BY_VERSION'],
} as const);
export const DENY_CHECK = Object.freeze({
  policyName: 'diagnosis.safety-check',
  policyVersion: 'v2',
  outcome: 'deny',
  reasonCodes: ['TEST_REASON'],
} as const);

/** A reviewer is a platform assignment found by the permission it holds, never by role key (R10). */
export async function assignReviewer(api: IdentityApi, userId: string): Promise<void> {
  await api.admin.rows(
    `INSERT INTO identity.role_assignments (user_id, role_id, scope_type)
     SELECT $1, r.id, 'platform' FROM identity.roles r
       JOIN identity.role_permissions rp ON rp.role_id = r.id
       JOIN identity.permissions p ON p.id = rp.permission_id
      WHERE p.key = 'diagnostic.review.complete' AND r.kind = 'staff' AND r.scope_type = 'platform'
     RETURNING id`,
    [userId],
  );
}

/**
 * Platform staff who hold no Diagnosis permission: a staff role linked to one unrelated key. It
 * proves that being staff is not being a reviewer.
 */
async function assignOtherStaff(api: IdentityApi, userId: string): Promise<void> {
  const [role] = await api.admin.rows<{ id: string }>(
    `INSERT INTO identity.roles (key, kind, scope_type) VALUES ($1, 'staff', 'platform') RETURNING id`,
    [`fixture_staff_${randomUUID().slice(0, 8)}`],
  );
  if (role === undefined) throw new Error('staff fixture role not created');
  await api.admin.rows(
    `INSERT INTO identity.role_permissions (role_id, permission_id)
     SELECT $1, id FROM identity.permissions WHERE key = 'property.list' RETURNING role_id`,
    [role.id],
  );
  await api.admin.rows(
    `INSERT INTO identity.role_assignments (user_id, role_id, scope_type) VALUES ($1, $2, 'platform') RETURNING id`,
    [userId, role.id],
  );
}

/** Switches the suite to the real `Authorizer` and sets up the six actors and the owner's property. */
export async function setUpDiagnosisActors(api: IdentityApi): Promise<DiagnosisActors> {
  api.authorizer.useReal();
  const owner = await homeowner(api);
  const member = await activeUser(api);
  const stranger = await homeowner(api);
  const reviewer = await activeUser(api);
  const staff = await activeUser(api);
  await api.admin.rows(
    `INSERT INTO identity.household_members (household_id, user_id, household_role)
     VALUES ($1, $2, 'member') RETURNING id`,
    [owner.householdId, member.userId],
  );
  await assignReviewer(api, reviewer.userId);
  await assignOtherStaff(api, staff.userId);
  const created = await createPropertyCall(api, owner.principal, owner.householdId);
  if (created.status !== 201) throw new Error('the property fixture was not created');
  const propertyId = String(created.data.property_id);
  await grantHousehold(api, propertyId, owner.householdId);
  const actor = (
    kind: DiagnosisActorKind,
    user: { readonly principal: Principal; readonly userId: string } | undefined,
  ): DiagnosisActor => Object.freeze({ kind, principal: user?.principal, userId: user?.userId });
  return Object.freeze({
    householdId: owner.householdId,
    propertyId,
    actors: Object.freeze({
      anonymous: actor('anonymous', undefined),
      owner: actor('owner', owner),
      member: actor('member', member),
      stranger: actor('stranger', stranger),
      reviewer: actor('reviewer', reviewer),
      staff: actor('staff', staff),
    }),
  });
}

export const WORKER_ACTOR = Object.freeze({
  type: 'system',
  id: systemActorId('diagnosis.ai-worker'),
} as const);

/** Runs the application's worker-driven commands in a request-style unit of work. */
export function asWorker<T>(api: IdentityApi, work: (tx: Transaction) => Promise<T>): Promise<T> {
  return runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
    api.faults.transaction(work),
  );
}

export async function registerVersions(api: IdentityApi) {
  const suffix = randomUUID().slice(0, 8);
  const [model] = await api.admin.rows<{ id: string }>(
    "INSERT INTO diagnosis.model_versions (provider_key, model_key, version_label) VALUES ($1, $2, '1') RETURNING id",
    [`fixture-provider-${suffix}`, `fixture-model-${suffix}`],
  );
  const [prompt] = await api.admin.rows<{ id: string }>(
    "INSERT INTO diagnosis.prompt_versions (prompt_key, version_number, content_checksum) VALUES ($1, 1, repeat('a', 64)) RETURNING id",
    [`fixture-prompt-${suffix}`],
  );
  const [rule] = await api.admin.rows<{ id: string }>(
    "INSERT INTO diagnosis.rule_versions (rule_key, version_number, content_checksum) VALUES ($1, 1, repeat('a', 64)) RETURNING id",
    [`fixture-rule-${suffix}`],
  );
  return {
    providerKey: `fixture-provider-${suffix}`,
    modelVersionId: model?.id,
    promptVersionId: prompt?.id,
    ruleVersionId: rule?.id,
  };
}

export interface HeldCase {
  readonly caseId: string;
  readonly version: number;
}

/**
 * The two safety statements of the question set, confirmed, as every case of the homeowner app has
 * them. Without them a case needs a person whatever the policy says (G-HO-004-1). Written past the
 * API, so the case keeps its version.
 */
export async function confirmSafetyStatements(api: IdentityApi, caseId: string): Promise<void> {
  await api.admin.rows(
    `INSERT INTO diagnosis.intake_answers (diagnostic_case_id, question_key, answer, answered_at)
     SELECT $1, key, 'true'::jsonb, now()
       FROM unnest(ARRAY['placeholder_understood_emergency', 'placeholder_understood_not_watched']) AS key
     ON CONFLICT DO NOTHING RETURNING id`,
    [caseId],
  );
}

/** A case the owner opened and submitted over HTTP under `policy`, then moved to MEDIA_PROCESSING. */
export async function mediaProcessingCase(
  api: IdentityApi,
  fixtures: DiagnosisActors,
  policy: Parameters<IdentityApi['diagnosis']['safety']['script']>[0] | AppError = ALLOW_CHECK,
): Promise<HeldCase> {
  const owner = fixtures.actors.owner.principal;
  api.diagnosis.safety.script(policy);
  const made = await api.call({
    operationId: 'createDiagnosticCase',
    method: 'POST',
    path: '/api/v1/diagnostics',
    ...(owner === undefined ? {} : { principal: owner }),
    body: { property_id: fixtures.propertyId },
  });
  if (made.status !== 201) throw new Error('create answered ' + made.status.toString());
  const caseId = String(made.data.diagnostic_case_id);
  await confirmSafetyStatements(api, caseId);
  const submitted = await api.call({
    operationId: 'submitDiagnosticCase',
    method: 'POST',
    path: `/api/v1/diagnostics/${caseId}/submit`,
    ...(owner === undefined ? {} : { principal: owner }),
    body: { expected_version: made.data.version },
  });
  if (submitted.status !== 202) throw new Error('submit answered ' + submitted.status.toString());
  const media = await asWorker(api, (tx) =>
    api.diagnosis.application.commands.startMediaProcessing(tx, {
      actor: WORKER_ACTOR,
      operationId: randomUUID(),
      caseId,
      expectedVersion: Number(submitted.data.version),
    }),
  );
  return { caseId, version: media.data.version };
}

export const UNRESOLVED_POLICY = (): AppError => noActiveVersionError();

/** A case with a recorded SAFETY_ESCALATION analysis, waiting for a reviewer (REVIEW_REQUIRED). */
export async function escalatedCase(
  api: IdentityApi,
  fixtures: DiagnosisActors,
): Promise<HeldCase & { readonly reviewId: string }> {
  const held = await mediaProcessingCase(api, fixtures, ALLOW_CHECK);
  const versions = await registerVersions(api);
  const analyzing = await asWorker(api, (tx) =>
    api.diagnosis.application.commands.startAnalysis(tx, {
      actor: WORKER_ACTOR,
      operationId: randomUUID(),
      caseId: held.caseId,
      expectedVersion: held.version,
    }),
  );
  const recorded = await asWorker(api, (tx) =>
    api.diagnosis.application.commands.escalateSafety(tx, {
      actor: WORKER_ACTOR,
      operationId: randomUUID(),
      caseId: held.caseId,
      expectedVersion: analyzing.data.version,
      analysis: {
        kind: 'output',
        output: {
          outcome: 'SAFETY_ESCALATION',
          providerKey: versions.providerKey,
          modelVersionId: versions.modelVersionId,
          promptVersionId: versions.promptVersionId,
          ruleVersionId: versions.ruleVersionId,
          inputReferences: [{ kind: 'intake_answer', id: randomUUID() }],
          propertyContextVersion: 99,
        },
      },
    }),
  );
  if (recorded.data.status !== 'REVIEW_REQUIRED') throw new Error('the case was not escalated');
  return {
    caseId: held.caseId,
    version: recorded.data.version,
    reviewId: String(recorded.data.review_id),
  };
}

/** The owner's own stranger-proof property for a second household's case. */
export async function otherHouseholdProperty(api: IdentityApi): Promise<{
  readonly propertyId: string;
  readonly principal: Principal;
}> {
  const other = await homeowner(api);
  const created = await createPropertyCall(api, other.principal, other.householdId);
  const propertyId = String(created.data.property_id);
  await grantHousehold(api, propertyId, other.householdId);
  return { propertyId, principal: other.principal };
}

/**
 * One verified, processed upload on the case: what the media pipeline leaves, and the floor of a
 * reviewer-written result (FIX-DIAG-007 A-27). A metadata row only; no object is stored.
 */
export async function addProcessedMedia(api: IdentityApi, caseId: string): Promise<string> {
  const id = randomUUID();
  await api.admin.rows(
    `INSERT INTO diagnosis.media_assets
       (id, owner_entity_id, bucket, object_key, content_type, size_bytes, retention_policy,
        uploaded_by, uploaded_at, verified_at, processing_status)
     VALUES ($1, $2, 'test-bucket', $4, 'video/mp4', 500, 'DIAGNOSTIC_RAW_MEDIA', $3, now(), now(),
        'PROCESSED')
     RETURNING id`,
    [id, caseId, randomUUID(), `diagnostics/${caseId}/original/${id}`],
  );
  return id;
}

/**
 * A case a reviewer concluded with a result (CUSTOMER_DECISION, one HUMAN_REVIEWED recommendation,
 * one processed upload row), over HTTP as the household and the reviewer would (FIX-TECH-006: the
 * brief reads a published result). `scopeProse` is reviewer free text the brief must never serve.
 * `tradeCode` (FIX-DIAG-010) is the bookable trade the reviewer names; it must already exist in
 * Supply. Without it the result names no trade and offers no booking.
 */
export async function publishedCase(
  api: IdentityApi,
  fixtures: DiagnosisActors,
  scopeProse = 'needle-reviewer-prose-about-the-blower',
  tradeCode?: string,
): Promise<{ readonly caseId: string; readonly reviewId: string; readonly assetId: string }> {
  const held = await mediaProcessingCase(api, fixtures, UNRESOLVED_POLICY());
  const assetId = await addProcessedMedia(api, held.caseId);
  const reviewer = fixtures.actors.reviewer.principal;
  if (reviewer === undefined) throw new Error('no reviewer');
  const M = '/api/v1/manage';
  const post = (operationId: string, path: string, body: unknown) =>
    api.call({ operationId, method: 'POST', path, principal: reviewer, body });
  const routed = await post(
    'routeHeldCaseToReview',
    `${M}/diagnostics/${held.caseId}/route-to-review`,
    { expected_version: held.version },
  );
  const reviewId = String(routed.data.review_id);
  const started = await post('startHumanReview', `${M}/diagnostic-reviews/${reviewId}/start`, {
    expected_version: routed.data.version,
  });
  const done = await post(
    'concludeHeldCaseWithResult',
    `${M}/diagnostic-reviews/${reviewId}/conclude-with-result`,
    {
      expected_version: Number(started.data.case_version),
      recommendation_code: 'TEST_INSPECT_BLOWER',
      scope_content: { summary: scopeProse },
      ...(tradeCode === undefined ? {} : { trade_code: tradeCode }),
    },
  );
  if (done.status !== 200) throw new Error('conclude answered ' + done.status.toString());
  return { caseId: held.caseId, reviewId, assetId };
}
