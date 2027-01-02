import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  type ClaimEvidenceKind,
  type ClaimStatus,
  isClaimEvidenceKind,
  isClaimOutcomeCode,
  isClaimStatus,
} from '../../domain/aggregates/claim.js';
import {
  type EligibilityBlockSubjectType,
  isEligibilityBlockClearReasonCode,
  isEligibilityBlockSubjectType,
} from '../../domain/aggregates/eligibility-block.js';
import { policySnapshot } from '../../domain/aggregates/policy-decision.js';
import {
  isComplaintCategoryCode,
  isComplaintSubjectKind,
} from '../../domain/aggregates/complaint.js';
import { isIncidentReasonCode } from '../../domain/aggregates/incident.js';
import { policyConditions } from '../../domain/aggregates/policy-version.js';
import {
  type RetentionHoldSubjectType,
  isRetentionHoldKind,
  isRetentionHoldSubjectType,
} from '../../domain/aggregates/retention-hold.js';
import { RISK_REQUEST_INVALID } from '../../domain/errors/risk-errors.js';
import { isSubjectReference, isUuid } from '../../domain/value-objects/identifiers.js';
import { assertSubjectPath } from '../../domain/value-objects/subject-path.js';
import { transitionReason } from '../../domain/state-machines/transition-reason.js';

/**
 * The closed request readers of the Trust & Risk authoring routes (FIX-RISK-005 decision D7). Each
 * reads one route's path parameter, body or query parameters and returns the command's input
 * fields, or throws `RISK_REQUEST_INVALID` with `details.fields` naming the fields at fault (`body`
 * for a body that is not an object or holds a key outside the route's closed set), never a value or
 * a key the client sent. So a command's own input checks (`TypeError`) stay programming errors of a
 * composition, never a 500 answered to a malformed request. A reason's presence, length and content
 * stay the lifecycle's (`RISK_TRANSITION_REASON_REQUIRED`); a scope's form stays `PolicyScope`'s
 * (`POLICY_SCOPE_INVALID`); whether a Market or Service Region exists is read by the route from
 * Home Intelligence (ADR-0010 PE-15; ADR-0011 S4). The actor never comes from a body: the route
 * passes the request's internal user.
 */

/** `RISK_REQUEST_INVALID` naming the fields at fault, sorted and unique, never their values. */
export function requestInvalid(fields: readonly string[]): AppError {
  return new AppError(RISK_REQUEST_INVALID, {
    details: { fields: [...new Set(fields)].sort() },
  });
}

function readBody(body: unknown, allowed: readonly string[]): Readonly<Record<string, unknown>> {
  if (body === undefined) return Object.freeze({});
  if (!isRecord(body) || Array.isArray(body)) throw requestInvalid(['body']);
  if (Object.keys(body).some((key) => !allowed.includes(key))) throw requestInvalid(['body']);
  return body;
}

/** A path or body identifier: a uuid, lower-cased, or `RISK_REQUEST_INVALID` naming `field`. */
export function readId(value: unknown, field: string): string {
  if (!isUuid(value)) throw requestInvalid([field]);
  return value.toLowerCase();
}

/** An RFC 3339 instant with an explicit offset. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

/** An absent instant is `undefined`, `null` is kept, a string must be an RFC 3339 instant. */
function readInstant(value: unknown, field: string): Date | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'string' || !INSTANT.test(value)) throw requestInvalid([field]);
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) throw requestInvalid([field]);
  return at;
}

/** The one geography node a version's scope names (D3); the route turns it into the full path. */
export type GeographyScopeNode =
  | { readonly kind: 'global' }
  | { readonly kind: 'country'; readonly country: string }
  | { readonly kind: 'state'; readonly country: string; readonly state: string }
  | { readonly kind: 'market'; readonly id: string }
  | { readonly kind: 'service_region'; readonly id: string };

/** The geography node, and the trade the version is for (PE-2 as amended 2026-12-28), if any. */
export type ScopeNode = GeographyScopeNode & { readonly trade?: string };

function readScopeNode(value: unknown): ScopeNode {
  if (value === undefined || !isRecord(value) || Array.isArray(value)) {
    throw requestInvalid(['scope']);
  }
  const { trade, ...geography } = value;
  const node = readGeographyNode(geography);
  if (trade === undefined) return node;
  return Object.freeze({ ...node, trade: readId(trade, 'scope') });
}

function readGeographyNode(value: Readonly<Record<string, unknown>>): GeographyScopeNode {
  const keys = Object.keys(value).sort();
  const text = (key: string): string => {
    const found = value[key];
    if (typeof found !== 'string') throw requestInvalid(['scope']);
    return found;
  };
  const shape = keys.join(',');
  if (shape === '') return Object.freeze({ kind: 'global' });
  if (shape === 'country') return Object.freeze({ kind: 'country', country: text('country') });
  if (shape === 'country,state') {
    return Object.freeze({ kind: 'state', country: text('country'), state: text('state') });
  }
  if (shape === 'market')
    return Object.freeze({ kind: 'market', id: readId(value.market, 'scope') });
  if (shape === 'service_region') {
    return Object.freeze({ kind: 'service_region', id: readId(value.service_region, 'scope') });
  }
  // any other key or combination names no single geography node (D3)
  throw requestInvalid(['scope']);
}

/** The body of `POST /manage/policies/{policyName}/versions`. */
export interface CreateVersionRequest {
  readonly policyName: string;
  readonly scope: ScopeNode;
  readonly values: Readonly<Record<string, unknown>>;
  readonly effectiveFrom: Date | null;
  readonly effectiveTo: Date | null;
}

/** A policy name in the path: a non-empty string of at most 128 characters; its form is the lifecycle's. */
function readPolicyName(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
    throw requestInvalid(['policy_name']);
  }
  return value;
}

export function readCreateVersion(policyName: unknown, body: unknown): CreateVersionRequest {
  const name = readPolicyName(policyName);
  const fields = readBody(body, ['scope', 'values', 'effective_from', 'effective_to']);
  const scope = readScopeNode(fields.scope);
  const values: unknown = fields.values;
  if (!isRecord(values) || Array.isArray(values)) throw requestInvalid(['values']);
  try {
    policyConditions(values);
  } catch {
    throw requestInvalid(['values']);
  }
  const effectiveFrom = readInstant(fields.effective_from, 'effective_from') ?? null;
  const effectiveTo = readInstant(fields.effective_to, 'effective_to') ?? null;
  if (
    effectiveTo !== null &&
    (effectiveFrom === null || effectiveTo.getTime() < effectiveFrom.getTime())
  ) {
    throw requestInvalid(['effective_to']);
  }
  return Object.freeze({ policyName: name, scope, values, effectiveFrom, effectiveTo });
}

/** A transition body: `expected_version` (read by the pipeline) and the route's own fields. */
export interface TransitionRequest {
  readonly reason: unknown;
  /** Activate only: `undefined` keeps the stored start. */
  readonly effectiveFrom?: Date;
  /** Activate only: `undefined` keeps the stored end, `null` opens it. */
  readonly effectiveTo?: Date | null;
}

export type TransitionKind = 'validate' | 'reasoned' | 'activate';

const TRANSITION_FIELDS: Readonly<Record<TransitionKind, readonly string[]>> = Object.freeze({
  validate: ['expected_version'],
  reasoned: ['expected_version', 'reason'],
  activate: ['expected_version', 'reason', 'effective_from', 'effective_to'],
});

export function readTransition(kind: TransitionKind, body: unknown): TransitionRequest {
  const allowed = TRANSITION_FIELDS[kind];
  const fields = readBody(body, allowed);
  if (kind !== 'activate') return Object.freeze({ reason: fields.reason });
  const from = readInstant(fields.effective_from, 'effective_from');
  if (from === null) throw requestInvalid(['effective_from']);
  const to = readInstant(fields.effective_to, 'effective_to');
  return Object.freeze({
    reason: fields.reason,
    ...(from === undefined ? {} : { effectiveFrom: from }),
    ...(to === undefined ? {} : { effectiveTo: to }),
  });
}

/** A subject reference of a hold query. */
export interface SubjectRequest {
  readonly type: string;
  readonly id: string;
}

function readSubject(type: unknown, id: unknown): SubjectRequest {
  const candidate = { type, id };
  if (!isSubjectReference(candidate)) {
    const fields: string[] = [];
    if (!isSubjectReference({ type, id: 'x' })) fields.push('subject_type');
    if (!isSubjectReference({ type: 'x', id })) fields.push('subject_id');
    throw requestInvalid(fields.length === 0 ? ['subject_type', 'subject_id'] : fields);
  }
  return Object.freeze({ type: candidate.type, id: candidate.id });
}

/** The body of `POST /manage/retention-holds`. */
export interface PlaceHoldRequest {
  readonly subject: { readonly type: RetentionHoldSubjectType; readonly id: string };
  readonly kind: 'legal' | 'claim';
  readonly reason: unknown;
}

/** The subject is of a known kind and its id a uuid; the route asks the owning domain if it exists. */
export function readPlaceHold(body: unknown): PlaceHoldRequest {
  const fields = readBody(body, ['subject_type', 'subject_id', 'kind', 'reason']);
  const { subject_type: type, subject_id: id } = fields;
  const typeKnown = isRetentionHoldSubjectType(type);
  if (!typeKnown || !isUuid(id)) {
    throw requestInvalid([
      ...(typeKnown ? [] : ['subject_type']),
      ...(isUuid(id) ? [] : ['subject_id']),
    ]);
  }
  const subject = Object.freeze({ type, id: id.toLowerCase() });
  if (!isRetentionHoldKind(fields.kind)) throw requestInvalid(['kind']);
  return Object.freeze({ subject, kind: fields.kind, reason: fields.reason });
}

/** The query of `GET /manage/retention-holds?subject_type=&subject_id=`. */
export function readHoldQuery(query: URLSearchParams): SubjectRequest {
  const unknown = [...query.keys()].some((key) => key !== 'subject_type' && key !== 'subject_id');
  if (unknown) throw requestInvalid(['query']);
  if (query.getAll('subject_type').length > 1 || query.getAll('subject_id').length > 1) {
    throw requestInvalid(['query']);
  }
  return readSubject(query.get('subject_type') ?? undefined, query.get('subject_id') ?? undefined);
}

/** The body of `POST /manage/eligibility-blocks/{blockId}/override` (FIX-RISK-012 D-10). */
export interface OverrideBlockRequest {
  readonly clearReasonCode: string;
  readonly reason: unknown;
}

export function readOverrideBlock(body: unknown): OverrideBlockRequest {
  const fields = readBody(body, ['clear_reason_code', 'reason']);
  if (!isEligibilityBlockClearReasonCode(fields.clear_reason_code)) {
    throw requestInvalid(['clear_reason_code']);
  }
  return Object.freeze({ clearReasonCode: fields.clear_reason_code, reason: fields.reason });
}

/** A technician or contractor named by a staff block route (FIX-RISK-014 D-2, D-6). */
export interface BlockSubjectRequest {
  readonly type: EligibilityBlockSubjectType;
  readonly id: string;
}

function readBlockSubject(type: unknown, id: unknown): BlockSubjectRequest {
  const faults: string[] = [];
  if (!isEligibilityBlockSubjectType(type)) faults.push('subject_type');
  if (!isUuid(id)) faults.push('subject_id');
  if (faults.length > 0) throw requestInvalid(faults);
  return Object.freeze({
    type: type as EligibilityBlockSubjectType,
    id: (id as string).toLowerCase(),
  });
}

/**
 * The query of `GET /manage/eligibility-blocks` and `GET /manage/manual-overrides` (FIX-RISK-014
 * D-6): exactly `subject_type` (`technician` or `contractor`) and `subject_id` (a uuid), each once.
 */
export function readBlockSubjectQuery(query: URLSearchParams): BlockSubjectRequest {
  const unknown = [...query.keys()].some((key) => key !== 'subject_type' && key !== 'subject_id');
  if (unknown) throw requestInvalid(['query']);
  if (query.getAll('subject_type').length > 1 || query.getAll('subject_id').length > 1) {
    throw requestInvalid(['query']);
  }
  return readBlockSubject(
    query.get('subject_type') ?? undefined,
    query.get('subject_id') ?? undefined,
  );
}

/** The body of `POST /manage/eligibility-blocks` (FIX-RISK-014 D-2, D-3). */
export interface CreateBlockRequest {
  readonly subject: BlockSubjectRequest;
  /** Checked here and again by the command (`RISK_TRANSITION_REASON_REQUIRED`). */
  readonly reason: string;
}

/**
 * The body of the block create route. The reason is checked here, after the subject's form and
 * before the route reads the subject from Supply (review item 1: D-3 "before any read or write"); the
 * command checks it again for its other callers.
 */
export function readCreateBlock(body: unknown): CreateBlockRequest {
  if (body === undefined) throw requestInvalid(['body']);
  const fields = readBody(body, ['subject_type', 'subject_id', 'reason']);
  const subject = readBlockSubject(fields.subject_type, fields.subject_id);
  return Object.freeze({ subject, reason: transitionReason(fields.reason) });
}

/** The path of `GET /manage/policies/{policyName}/versions` (FIX-RISK-014 D-7). */
export function readPolicyVersionsPath(policyName: unknown): string {
  return readPolicyName(policyName);
}

/** The body of `POST /manage/policies/{policyName}/preview` as `previewPolicy` takes it (D-8). */
export interface PreviewPolicyRequest {
  readonly policyName: string;
  readonly subject: SubjectRequest;
  /** The subject path of ADR-0010 PE-3: `{ geography: { country?, state?, market?, serviceRegion? }, trade? }`. */
  readonly scope: {
    readonly geography: Readonly<Record<string, string>>;
    readonly trade?: string;
  };
  readonly context: unknown;
}

const PREVIEW_SCOPE_KEYS: Readonly<Record<string, string>> = Object.freeze({
  country: 'country',
  state: 'state',
  market: 'market',
  service_region: 'serviceRegion',
});

/**
 * Reads a preview body (FIX-RISK-014 D-8): `subject_type` and `subject_id` (a subject reference),
 * `scope` (an object of `country`, `state`, `market`, `service_region` and `trade`, each optional
 * text, checked as a PE-3 subject path) and `context` (plain JSON within the snapshot bound; whether
 * it fits the policy's schema is the query's `POLICY_CONTEXT_INVALID`). Every fault is
 * `RISK_REQUEST_INVALID` naming the field, never its value, so the query's `TypeError`s stay
 * programming errors.
 */
export function readPreviewPolicy(policyName: unknown, body: unknown): PreviewPolicyRequest {
  const name = readPolicyName(policyName);
  if (body === undefined) throw requestInvalid(['body']);
  const fields = readBody(body, ['subject_type', 'subject_id', 'scope', 'context']);
  const faults: string[] = [];
  let subject: SubjectRequest | undefined;
  try {
    subject = readSubject(fields.subject_type, fields.subject_id);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    const named: unknown = error.details?.fields;
    faults.push(...(Array.isArray(named) ? named.map(String) : ['subject_type', 'subject_id']));
  }
  let scope: PreviewPolicyRequest['scope'] | undefined;
  const raw: unknown = fields.scope;
  if (isRecord(raw) && !Array.isArray(raw)) {
    const geography: Record<string, string> = {};
    let trade: string | undefined;
    let valid = true;
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value !== 'string') valid = false;
      else if (key === 'trade') trade = value;
      else if (PREVIEW_SCOPE_KEYS[key] !== undefined) geography[PREVIEW_SCOPE_KEYS[key]] = value;
      else valid = false;
    }
    const candidate = Object.freeze({
      geography: Object.freeze(geography),
      ...(trade === undefined ? {} : { trade }),
    });
    try {
      if (valid) {
        assertSubjectPath(candidate, 'readPreviewPolicy');
        scope = candidate;
      }
    } catch {
      // a malformed path is a request fault, named below
    }
  }
  if (scope === undefined) faults.push('scope');
  try {
    if (fields.context === undefined) throw new TypeError('context is required');
    policySnapshot(fields.context, 'context');
  } catch {
    faults.push('context');
  }
  if (faults.length > 0 || subject === undefined || scope === undefined) {
    throw requestInvalid(faults);
  }
  return Object.freeze({ policyName: name, subject, scope, context: fields.context });
}

/** The body of `POST /manage/incidents` (FIX-RISK-007 D-8): every field required. */
export interface OpenIncidentRequest {
  readonly workOrderId: string;
  /** An upper-case token; whether it is on the approved list is the command's check. */
  readonly reasonCode: string;
  readonly occurredAt: Date;
}

export function readOpenIncident(body: unknown): OpenIncidentRequest {
  if (body === undefined) throw requestInvalid(['body']);
  const fields = readBody(body, ['work_order_id', 'reason_code', 'occurred_at']);
  const faults: string[] = [];
  if (!isUuid(fields.work_order_id)) faults.push('work_order_id');
  if (!isIncidentReasonCode(fields.reason_code)) faults.push('reason_code');
  let occurredAt: Date | null | undefined;
  try {
    occurredAt = readInstant(fields.occurred_at, 'occurred_at');
  } catch {
    occurredAt = undefined;
  }
  if (occurredAt === undefined || occurredAt === null) faults.push('occurred_at');
  if (faults.length > 0 || occurredAt === undefined || occurredAt === null) {
    throw requestInvalid(faults);
  }
  return Object.freeze({
    workOrderId: (fields.work_order_id as string).toLowerCase(),
    reasonCode: fields.reason_code as string,
    occurredAt,
  });
}

/** The query of `GET /manage/incidents` (FIX-RISK-007 D-9): exactly one `work_order_id`. */
export function readIncidentQuery(query: URLSearchParams): string {
  if ([...query.keys()].some((key) => key !== 'work_order_id')) throw requestInvalid(['query']);
  const ids = query.getAll('work_order_id');
  if (ids.length !== 1) throw requestInvalid(['work_order_id']);
  return readId(ids[0], 'work_order_id');
}

/** The body of `POST /manage/complaints` (FIX-RISK-008 D-11): every field required. */
export interface OpenComplaintRequest {
  readonly workOrderId: string;
  /** `WORK_ORDER`, `TECHNICIAN` or `CONTRACTOR`. */
  readonly subjectKind: string;
  /** An upper-case token; whether it is on the approved list is the command's check. */
  readonly categoryCode: string;
}

export function readOpenComplaint(body: unknown): OpenComplaintRequest {
  if (body === undefined) throw requestInvalid(['body']);
  const fields = readBody(body, ['work_order_id', 'subject_kind', 'category_code']);
  const faults: string[] = [];
  if (!isUuid(fields.work_order_id)) faults.push('work_order_id');
  if (!isComplaintSubjectKind(fields.subject_kind)) faults.push('subject_kind');
  if (!isComplaintCategoryCode(fields.category_code)) faults.push('category_code');
  if (faults.length > 0) throw requestInvalid(faults);
  return Object.freeze({
    workOrderId: (fields.work_order_id as string).toLowerCase(),
    subjectKind: fields.subject_kind as string,
    categoryCode: fields.category_code as string,
  });
}

/**
 * The body of a complaint step (`POST /manage/complaints/{complaintId}/<step>`, FIX-RISK-008 D-11):
 * `{ expected_version }` only, which the pipeline reads (FIX-API-004). A step carries no content
 * (OD-RISK-008-02), so any other key is refused.
 */
export function readComplaintStep(body: unknown): void {
  readBody(body, ['expected_version']);
}

/** The query of `GET /manage/complaints` (FIX-RISK-008 D-12): exactly one `work_order_id`. */
export function readComplaintQuery(query: URLSearchParams): string {
  if ([...query.keys()].some((key) => key !== 'work_order_id')) throw requestInvalid(['query']);
  const ids = query.getAll('work_order_id');
  if (ids.length !== 1) throw requestInvalid(['work_order_id']);
  return readId(ids[0], 'work_order_id');
}

/** The query of `GET /manage/fraud-signals` (FIX-RISK-011 D-9): exactly one `work_order_id`. */
export function readFraudSignalQuery(query: URLSearchParams): string {
  if ([...query.keys()].some((key) => key !== 'work_order_id')) throw requestInvalid(['query']);
  const ids = query.getAll('work_order_id');
  if (ids.length !== 1) throw requestInvalid(['work_order_id']);
  return readId(ids[0], 'work_order_id');
}

/** The body of `POST /manage/claims` (FIX-RISK-009 D-15): a work order, an optional incident. */
export interface OpenClaimRequest {
  readonly workOrderId: string;
  readonly incidentId: string | null;
}

export function readOpenClaim(body: unknown): OpenClaimRequest {
  if (body === undefined) throw requestInvalid(['body']);
  const fields = readBody(body, ['work_order_id', 'incident_id']);
  const faults: string[] = [];
  if (!isUuid(fields.work_order_id)) faults.push('work_order_id');
  const incident = fields.incident_id;
  if (incident !== undefined && incident !== null && !isUuid(incident)) faults.push('incident_id');
  if (faults.length > 0) throw requestInvalid(faults);
  return Object.freeze({
    workOrderId: (fields.work_order_id as string).toLowerCase(),
    incidentId: typeof incident === 'string' ? incident.toLowerCase() : null,
  });
}

/** The body of `POST /manage/claims/{claimId}/evidence` (FIX-RISK-009 D-15): both fields required. */
export interface ClaimEvidenceRequest {
  readonly kind: ClaimEvidenceKind;
  readonly referenceId: string;
}

export function readClaimEvidence(body: unknown): ClaimEvidenceRequest {
  if (body === undefined) throw requestInvalid(['body']);
  const fields = readBody(body, ['kind', 'reference_id']);
  const faults: string[] = [];
  if (!isClaimEvidenceKind(fields.kind)) faults.push('kind');
  if (!isUuid(fields.reference_id)) faults.push('reference_id');
  if (faults.length > 0) throw requestInvalid(faults);
  return Object.freeze({
    kind: fields.kind as ClaimEvidenceKind,
    referenceId: (fields.reference_id as string).toLowerCase(),
  });
}

/**
 * The body of a claim step without content (review, remediation, close): `expected_version` only,
 * which the pipeline validated (FIX-API-004).
 */
export function readClaimStep(body: unknown): void {
  readBody(body, ['expected_version']);
}

/**
 * The body of `POST /manage/claims/{claimId}/decision` (FIX-RISK-009 D-15): the outcome code beside
 * the `expected_version` the pipeline validated.
 */
export function readDecideClaim(body: unknown): { readonly outcomeCode: string } {
  if (body === undefined) throw requestInvalid(['body']);
  const fields = readBody(body, ['expected_version', 'outcome_code']);
  if (!isClaimOutcomeCode(fields.outcome_code)) throw requestInvalid(['outcome_code']);
  return Object.freeze({ outcomeCode: fields.outcome_code });
}

/** The query of `GET /manage/claims` (FIX-RISK-009 D-9): exactly one of `work_order_id`, `status`. */
export type ClaimQuery =
  | { readonly workOrderId: string; readonly status?: undefined }
  | { readonly status: ClaimStatus; readonly workOrderId?: undefined };

export function readClaimQuery(query: URLSearchParams): ClaimQuery {
  if ([...query.keys()].some((key) => key !== 'work_order_id' && key !== 'status')) {
    throw requestInvalid(['query']);
  }
  const ids = query.getAll('work_order_id');
  const statuses = query.getAll('status');
  if (ids.length + statuses.length !== 1) throw requestInvalid(['query']);
  if (ids.length === 1) return Object.freeze({ workOrderId: readId(ids[0], 'work_order_id') });
  const status = statuses[0];
  if (!isClaimStatus(status)) throw requestInvalid(['status']);
  return Object.freeze({ status });
}
