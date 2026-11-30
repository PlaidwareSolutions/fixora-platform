/**
 * The closed vocabularies of the `operations` schema (FIX-OPS-001 decision D-3). Each list is held
 * equal to its named CHECK constraint of the `operations-foundation` migration by the schema suite, and to the machine of
 * Operations specification section 5 by `vocabulary.test.ts`. The moves between states are
 * FIX-OPS-003's. A value no source defines is not here: case kinds, subject and target types,
 * manual-action kinds, queue keys, reason and outcome codes stay opaque (OD-W8-14, OD-W8-15 and
 * OD-W8-17 are FIX-OPS-002 and FIX-OPS-004's).
 */

/** Specification section 5, `OpsCase`. */
export const OPS_CASE_STATES = Object.freeze([
  'OPEN',
  'ASSIGNED',
  'IN_PROGRESS',
  'WAITING_EXTERNAL',
  'WAITING_CUSTOMER',
  'RESOLVED',
  'CLOSED',
  'ESCALATED',
] as const);
export type OpsCaseState = (typeof OPS_CASE_STATES)[number];

/** Specification section 5, `ManualAction`. */
export const MANUAL_ACTION_STATES = Object.freeze([
  'PROPOSED',
  'AUTHORIZED',
  'EXECUTING',
  'SUCCEEDED',
  'FAILED',
  'REJECTED',
] as const);
export type ManualActionState = (typeof MANUAL_ACTION_STATES)[number];

/** The aggregates a log context names (decision D-19). */
export const OPERATIONS_AGGREGATES = Object.freeze([
  'OpsCase',
  'ManualAction',
  'OpsQueue',
  'RunbookReference',
  'SLA',
] as const);
export type OperationsAggregate = (typeof OPERATIONS_AGGREGATES)[number];

const member =
  <T extends string>(values: readonly T[]) =>
  (value: unknown): value is T =>
    typeof value === 'string' && (values as readonly string[]).includes(value);

export const isOpsCaseState = member(OPS_CASE_STATES);
export const isManualActionState = member(MANUAL_ACTION_STATES);
export const isOperationsAggregate = member(OPERATIONS_AGGREGATES);
