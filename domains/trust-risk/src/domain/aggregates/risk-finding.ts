import type { SystemActorRegistry } from '@fixora/platform-events';
import { isRecord } from '@fixora/shared-types';

import { type ActorReference, actorReference } from '../value-objects/actor-reference.js';
import { type SubjectReference, subjectReference, uuid } from '../value-objects/identifiers.js';

/**
 * The Risk finding aggregate (FIX-RISK-006 decisions D-1 to D-4; Trust & Risk specification
 * sections 3 and 6), in `risk.risk_findings`: a durable, reviewable record that something about
 * another domain's aggregate needs a person's attention. It is held as a plain `{ type, id }`
 * subject reference (for a Diagnosis safety escalation the case id) with no foreign key, and holds
 * no case content: no answer, transcript, media reference, reason text or payload. Its content is
 * fixed once recorded (`risk_findings_immutable`); rows are never deleted. Nothing in this module
 * or its repository acts on a finding: a finding never triggers adverse action by itself
 * (invariant 6).
 */

/** The kinds of finding this requirement records; refused by `risk_findings_kind_check` too. */
export const RISK_FINDING_KINDS = Object.freeze(['SAFETY_ESCALATION'] as const);

export type RiskFindingKind = (typeof RISK_FINDING_KINDS)[number];

export function isRiskFindingKind(value: unknown): value is RiskFindingKind {
  return typeof value === 'string' && (RISK_FINDING_KINDS as readonly string[]).includes(value);
}

/** The subject type of a Diagnosis case. */
export const DIAGNOSTIC_CASE_SUBJECT = 'diagnostic_case';

/**
 * The finding statuses (proposed amendment A-4: the specification defines no finding state
 * machine). Only `OPEN` is written by this requirement; no transition command exists yet.
 */
export const RISK_FINDING_STATUSES = Object.freeze(['OPEN', 'ACKNOWLEDGED', 'CLOSED'] as const);

export type RiskFindingStatus = (typeof RISK_FINDING_STATUSES)[number];

export function isRiskFindingStatus(value: unknown): value is RiskFindingStatus {
  return typeof value === 'string' && (RISK_FINDING_STATUSES as readonly string[]).includes(value);
}

/** The statuses the risk queue lists: findings still waiting for a person. */
export const RISK_QUEUE_STATUSES: readonly RiskFindingStatus[] = Object.freeze([
  'OPEN',
  'ACKNOWLEDGED',
]);

/** The severity of a finding no governed classification has rated. */
export const SEVERITY_UNCLASSIFIED = 'unclassified';

/**
 * The severity scale: a **governed placeholder** (OD-W2-04, FD-03). The hazard categories and the
 * scale are the founder's; until they are decided the only value that can be recorded without
 * inventing one is `unclassified`, and the finding is queued for review. When the scale is decided,
 * this list and the severity policy change; the table and the pairing rule below do not.
 */
export const RISK_SEVERITY_VALUES: readonly string[] = Object.freeze([SEVERITY_UNCLASSIFIED]);

export function isRiskSeverity(value: unknown): value is string {
  return typeof value === 'string' && RISK_SEVERITY_VALUES.includes(value);
}

/** The aggregate as the repository reads it. */
export interface RiskFindingAggregate {
  readonly id: string;
  readonly subject: SubjectReference;
  readonly kind: RiskFindingKind;
  readonly severity: string;
  /** The policy version that classified the finding; `null` exactly when `unclassified`. */
  readonly policyVersionId: string | null;
  readonly sourceEvent: { readonly id: string; readonly type: string } | null;
  /** What caused the finding (for a safety escalation the analysis id), or `null`. */
  readonly causeId: string | null;
  readonly operationId: string;
  readonly status: RiskFindingStatus;
  readonly createdBy: ActorReference;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** What `record` inserts; the finding starts `OPEN`. */
export interface NewRiskFinding {
  readonly subject: SubjectReference;
  readonly kind: RiskFindingKind;
  readonly severity: string;
  readonly policyVersionId: string | null;
  readonly sourceEvent: { readonly id: string; readonly type: string } | null;
  readonly causeId: string | null;
  readonly operationId: string;
  readonly createdBy: ActorReference;
}

const EVENT_TYPE = /^fixora\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

/**
 * Checks and normalises a finding before any statement: a known kind, a severity of the scale with
 * its policy version if and only if it is classified, uuids lower-cased, a source event as an id
 * and a type together, and an actor that satisfies ADR-0012. The `TypeError` names the field and
 * the rule, never the value.
 */
export function newRiskFinding(input: unknown, registry?: SystemActorRegistry): NewRiskFinding {
  if (!isRecord(input)) throw new TypeError('newRiskFinding: input must be an object');
  if (!isRiskFindingKind(input.kind)) {
    throw new TypeError('newRiskFinding: kind must be a known finding kind');
  }
  const severity = input.severity === undefined ? SEVERITY_UNCLASSIFIED : input.severity;
  if (!isRiskSeverity(severity)) {
    throw new TypeError(
      'newRiskFinding: severity must be on the severity scale (only unclassified until OD-W2-04)',
    );
  }
  const policyVersionId =
    input.policyVersionId === undefined || input.policyVersionId === null
      ? null
      : uuid(input.policyVersionId, 'newRiskFinding: policyVersionId');
  if ((severity === SEVERITY_UNCLASSIFIED) !== (policyVersionId === null)) {
    throw new TypeError(
      'newRiskFinding: a classified finding names the policy version that classified it, and an unclassified one names none',
    );
  }
  let sourceEvent: NewRiskFinding['sourceEvent'] = null;
  if (input.sourceEvent !== undefined && input.sourceEvent !== null) {
    const source = input.sourceEvent;
    if (!isRecord(source) || typeof source.type !== 'string' || !EVENT_TYPE.test(source.type)) {
      throw new TypeError('newRiskFinding: sourceEvent must be { id: uuid, type: event type }');
    }
    sourceEvent = Object.freeze({
      id: uuid(source.id, 'newRiskFinding: sourceEvent.id'),
      type: source.type,
    });
  }
  const causeId =
    input.causeId === undefined || input.causeId === null
      ? null
      : uuid(input.causeId, 'newRiskFinding: causeId');
  return Object.freeze({
    subject: subjectReference(input.subject, 'newRiskFinding: subject'),
    kind: input.kind,
    severity,
    policyVersionId,
    sourceEvent,
    causeId,
    operationId: uuid(input.operationId, 'newRiskFinding: operationId'),
    createdBy: actorReference(input.createdBy, 'newRiskFinding: createdBy', registry),
  });
}
