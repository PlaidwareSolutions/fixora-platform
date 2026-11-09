import type { SystemActorRegistry } from '@fixora/platform-events';
import { type JsonObject, isRecord } from '@fixora/shared-types';

import { transitionReason } from '../state-machines/transition-reason.js';
import { type ActorReference, actorReference } from '../value-objects/actor-reference.js';
import { MAX_POLICY_NAME_LENGTH, characterLength, uuid } from '../value-objects/identifiers.js';
import {
  type EligibilityBlockClearReasonCode,
  type EligibilityBlockSubject,
  eligibilityBlockSubject,
  isEligibilityBlockClearReasonCode,
} from './eligibility-block.js';

/**
 * The Manual override aggregate (FIX-RISK-012 decisions D-1, D-2 and D-9; Trust & Risk specification
 * sections 3 and 6, invariant 4), in `risk.manual_overrides`: the record of a person's decision to
 * override an eligibility outcome: who (a user), under which authority (the permission and the
 * sign-in time the command checked), why (a reason, RESTRICTED), what it was and became (closed
 * before and after summaries), and which policy it relates to. Never updated, never deleted.
 */

export const MANUAL_OVERRIDE_KINDS = Object.freeze([
  'ELIGIBILITY_BLOCK_CLEAR',
  'TECHNICIAN_REINSTATEMENT',
] as const);

export type ManualOverrideKind = (typeof MANUAL_OVERRIDE_KINDS)[number];

export function isManualOverrideKind(value: unknown): value is ManualOverrideKind {
  return typeof value === 'string' && (MANUAL_OVERRIDE_KINDS as readonly string[]).includes(value);
}

/**
 * The declared policy that governs eligibility requirements (FIX-RISK-013 D-2), recorded as the
 * related policy of every override (D-9). A constant name, not a value: the version label is read
 * from the policy at the time and may be absent.
 */
export const OVERRIDE_RELATED_POLICY = 'trust-risk.technician-compliance';

/** The aggregate as the repository reads it. */
export interface ManualOverrideAggregate {
  readonly id: string;
  readonly kind: ManualOverrideKind;
  readonly subject: EligibilityBlockSubject;
  readonly contractorId: string;
  readonly blockId: string | null;
  readonly clearReasonCode: EligibilityBlockClearReasonCode | null;
  /** RESTRICTED free text: never logged, never in an event or a response. */
  readonly reason: string;
  readonly before: JsonObject;
  readonly after: JsonObject;
  readonly policyName: string;
  /** `v<n>`, or `null` when no version was active at that instant. */
  readonly policyVersionLabel: string | null;
  readonly actor: ActorReference;
  readonly permissionKey: string;
  readonly signedInAt: Date;
  readonly operationId: string;
  readonly createdAt: Date;
}

/** What `create` inserts. */
export interface NewManualOverride {
  readonly kind: ManualOverrideKind;
  readonly subject: EligibilityBlockSubject;
  readonly contractorId: string;
  readonly blockId: string | null;
  readonly clearReasonCode: EligibilityBlockClearReasonCode | null;
  readonly reason: string;
  readonly before: JsonObject;
  readonly after: JsonObject;
  readonly policyName: string;
  readonly policyVersionLabel: string | null;
  readonly actor: ActorReference;
  readonly permissionKey: string;
  readonly signedInAt: Date;
  readonly operationId: string;
}

const POLICY_LABEL = /^v[1-9][0-9]*$/;

function summary(value: unknown, field: string): JsonObject {
  if (!isRecord(value) || Array.isArray(value)) {
    throw new TypeError(`${field} must be an object`);
  }
  return value as JsonObject;
}

/**
 * Checks and normalises an override before any statement: a known kind, a subject, the contractor
 * and operation as uuids, the block and clear reason exactly when the kind clears a block, the
 * reason (`transitionReason`: non-blank, at most 1,000 code points, no control character), closed
 * summaries as objects, a policy name and an optional `v<n>` label, a `user` actor, a permission key
 * and a valid sign-in time. The `TypeError` names the field and the rule, never the value.
 */
export function newManualOverride(
  input: unknown,
  registry?: SystemActorRegistry,
): NewManualOverride {
  if (!isRecord(input)) throw new TypeError('newManualOverride: input must be an object');
  if (!isManualOverrideKind(input.kind)) {
    throw new TypeError('newManualOverride: kind must be a known override kind');
  }
  const subject = eligibilityBlockSubject(input.subject, 'newManualOverride: subject');
  if (input.kind === 'TECHNICIAN_REINSTATEMENT' && subject.type !== 'technician') {
    throw new TypeError('newManualOverride: a reinstatement concerns a technician');
  }
  const clears = input.kind === 'ELIGIBILITY_BLOCK_CLEAR';
  const blockId =
    input.blockId === undefined || input.blockId === null
      ? null
      : uuid(input.blockId, 'newManualOverride: blockId');
  const clearReasonCode = input.clearReasonCode ?? null;
  if (clears !== (blockId !== null) || clears !== (clearReasonCode !== null)) {
    throw new TypeError(
      'newManualOverride: a block and a clear reason belong to a clear override only',
    );
  }
  if (clearReasonCode !== null && !isEligibilityBlockClearReasonCode(clearReasonCode)) {
    throw new TypeError('newManualOverride: clearReasonCode must be a known clear reason code');
  }
  const actor = actorReference(input.actor, 'newManualOverride: actor', registry);
  if (actor.type !== 'user') throw new TypeError('newManualOverride: actor must be a user');
  const policyName = input.policyName;
  if (
    typeof policyName !== 'string' ||
    policyName.length === 0 ||
    characterLength(policyName) > MAX_POLICY_NAME_LENGTH
  ) {
    throw new TypeError('newManualOverride: policyName must be a bounded name');
  }
  const label = input.policyVersionLabel ?? null;
  if (label !== null && (typeof label !== 'string' || !POLICY_LABEL.test(label))) {
    throw new TypeError('newManualOverride: policyVersionLabel must be v<n> or null');
  }
  if (
    typeof input.permissionKey !== 'string' ||
    input.permissionKey.length < 1 ||
    input.permissionKey.length > 128
  ) {
    throw new TypeError('newManualOverride: permissionKey must be a permission key');
  }
  if (!(input.signedInAt instanceof Date) || Number.isNaN(input.signedInAt.getTime())) {
    throw new TypeError('newManualOverride: signedInAt must be a valid Date');
  }
  return Object.freeze({
    kind: input.kind,
    subject,
    contractorId: uuid(input.contractorId, 'newManualOverride: contractorId'),
    blockId,
    clearReasonCode: clearReasonCode,
    reason: transitionReason(input.reason),
    before: summary(input.before, 'newManualOverride: before'),
    after: summary(input.after, 'newManualOverride: after'),
    policyName,
    policyVersionLabel: label,
    actor,
    permissionKey: input.permissionKey,
    signedInAt: input.signedInAt,
    operationId: uuid(input.operationId, 'newManualOverride: operationId'),
  });
}
