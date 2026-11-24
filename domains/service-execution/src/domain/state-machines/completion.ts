import { AppError } from '@fixora/platform-errors';

import type { CompletionEvidence } from '../aggregates/model.js';
import {
  SERVICE_COMPLETION_CONDITIONS_NOT_MET,
  SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED,
} from '../errors/service-rule-errors.js';
import { isRecord } from '../value-objects/checks.js';
import { EVIDENCE_KINDS, type EvidenceKind, isEvidenceKind } from '../value-objects/vocabulary.js';
import { assertOwnRows } from './common.js';

/**
 * Invariant 5 (FIX-SVC-003 decision D-7; OD-W5-08 option B). Completion requires the configured
 * evidence conditions. The configuration is versioned governed configuration (ADR-0010) the caller
 * reads and passes in; none is evaluated or stored here, and no list content, checklist item or
 * waiver is invented. With no usable configuration completion is refused and reaches a person.
 */

export interface RequiredEvidence {
  readonly kind: EvidenceKind;
  /** At least this many objects of the kind (a positive integer). */
  readonly minimum: number;
}

export interface CompletionConditions {
  readonly policyName: string;
  readonly policyVersion: number;
  readonly requiredEvidence: readonly RequiredEvidence[];
}

const POLICY_NAME = /^[a-z][a-z0-9_.-]{0,127}$/;

function unconfigured(): AppError {
  return new AppError(SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED, {
    details: { ops_review: true },
  });
}

/**
 * A usable configuration, or `SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED`. Missing, malformed,
 * empty, a duplicated kind or a hole in the list are all "not configured": completion is never
 * allowed by default (OD-W5-08 placeholder).
 */
export function usableConditions(conditions: unknown): CompletionConditions {
  if (!isRecord(conditions)) throw unconfigured();
  const { policyName, policyVersion, requiredEvidence } = conditions;
  if (typeof policyName !== 'string' || !POLICY_NAME.test(policyName)) throw unconfigured();
  if (
    typeof policyVersion !== 'number' ||
    !Number.isSafeInteger(policyVersion) ||
    policyVersion < 1
  ) {
    throw unconfigured();
  }
  if (!Array.isArray(requiredEvidence) || requiredEvidence.length === 0) throw unconfigured();
  const seen = new Set<string>();
  const list: RequiredEvidence[] = [];
  for (const entry of Array.from(requiredEvidence as unknown[])) {
    if (!isRecord(entry) || !isEvidenceKind(entry.kind) || seen.has(entry.kind))
      throw unconfigured();
    const minimum = entry.minimum;
    if (typeof minimum !== 'number' || !Number.isSafeInteger(minimum) || minimum < 1) {
      throw unconfigured();
    }
    seen.add(entry.kind);
    list.push(Object.freeze({ kind: entry.kind, minimum }));
  }
  return Object.freeze({ policyName, policyVersion, requiredEvidence: Object.freeze(list) });
}

/** Evidence that counts: uploaded, verified and not being deleted. */
export const countsAsEvidence = (e: CompletionEvidence): boolean =>
  e.processingStatus === 'UPLOADED' &&
  e.deletionStatus === 'ACTIVE' &&
  e.verifiedAt instanceof Date;

/**
 * Throws `SERVICE_COMPLETION_CONDITIONS_NOT_MET` with the kinds still short of their minimum, in the
 * vocabulary's order. Returns the applied conditions for the caller's audit.
 */
export function requireCompletionConditions(
  conditions: unknown,
  evidence: unknown,
  workOrderId: string,
  operation: string,
): CompletionConditions {
  assertOwnRows(evidence, workOrderId, operation, 'evidence');
  const usable = usableConditions(conditions);
  const counts = new Map<EvidenceKind, number>();
  for (const e of evidence as readonly CompletionEvidence[]) {
    if (countsAsEvidence(e)) counts.set(e.evidenceKind, (counts.get(e.evidenceKind) ?? 0) + 1);
  }
  const short = new Set(
    usable.requiredEvidence.filter((r) => (counts.get(r.kind) ?? 0) < r.minimum).map((r) => r.kind),
  );
  if (short.size > 0) {
    throw new AppError(SERVICE_COMPLETION_CONDITIONS_NOT_MET, {
      details: { missing_kinds: EVIDENCE_KINDS.filter((k) => short.has(k)) },
    });
  }
  return usable;
}
