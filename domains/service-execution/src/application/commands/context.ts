import type { Transaction } from '@fixora/platform-database';

import type { WorkOrder, WorkOrderChange } from '../../domain/aggregates/model.js';
import type { ServiceActor } from '../../domain/state-machines/common.js';
import type { ScopeHistory } from '../../domain/state-machines/scope.js';
import { isDate, isText } from '../../domain/value-objects/checks.js';
import { type ScopePrice, scopePriceFromWire } from '../../domain/value-objects/price.js';
import type { AssignmentContext } from '../ports/fulfillment.js';
import {
  type CommandResult,
  type ServiceRuntime,
  type UserActor,
  type WorkOrderCommandData,
  claimOperation,
  notParticipant,
  observed,
  readId,
  requestInvalid,
  requireExpectedVersion,
  requireLiveAssignment,
  technicianActorFor,
  unchanged,
  userActor,
} from './runtime.js';

/**
 * The loading and identity steps the work-order commands share (FIX-SVC-002 plan section 3): the
 * work order, the actor's relation to it, the operation-id claim and the expected version, in the
 * handler order of specification section 7.
 */

export interface WorkOrderCommandInput {
  /** The authenticated user (`request.actor`), never a body field. */
  readonly actor: unknown;
  /** A fresh id per handler run (the route) or a deterministic one (a job retry). */
  readonly operationId: unknown;
  readonly workOrderId: unknown;
  /** The body's `expected_version` (FIX-API-004), where the route declares it. */
  readonly expectedVersion?: number;
}

export interface TechnicianContext {
  readonly actor: UserActor;
  readonly technician: ServiceActor;
  readonly workOrder: WorkOrder;
  /** The live Fulfillment assignment, read before the first write (review M1, m4). */
  readonly assignment: AssignmentContext;
  readonly now: Date;
}

/**
 * A technician command (D-13, D-18): an unknown work order, another technician's, an assignee whose
 * row is not ACTIVE and a work order whose assignment Fulfillment has ended (review M1) all answer
 * the one non-participant refusal, before anything is claimed or written.
 */
export async function asAssignedTechnician(
  runtime: ServiceRuntime,
  tx: Transaction,
  input: WorkOrderCommandInput,
  name: string,
  work: (context: TechnicianContext) => Promise<CommandResult<WorkOrderCommandData>>,
): Promise<CommandResult<WorkOrderCommandData>> {
  const actor = userActor(input.actor, name);
  const id = readId(input.workOrderId, 'work_order_id');
  return observed(runtime, name, id, async () => {
    const workOrder = await runtime.workOrders.loadWorkOrder(tx, id);
    if (workOrder === undefined) throw notParticipant();
    const technician = await technicianActorFor(runtime, actor.userId, workOrder);
    // every Fulfillment read happens before the first write, the operation claim included (m4)
    const assignment = await requireLiveAssignment(runtime, workOrder);
    if (!(await claimOperation(runtime, tx, { type: 'WorkOrder', id }, input.operationId, name))) {
      return unchanged(workOrder);
    }
    requireExpectedVersion(workOrder.version, input.expectedVersion);
    return work({ actor, technician, workOrder, assignment, now: runtime.clock() });
  });
}

/** Saves a work-order change under the version the operation read and returns the saved row. */
export const save = (
  runtime: ServiceRuntime,
  tx: Transaction,
  change: WorkOrderChange,
): Promise<WorkOrder> => runtime.workOrders.saveWorkOrder(tx, change);

/** The work order as it is after a child write bumped its version. */
export async function reload(
  runtime: ServiceRuntime,
  tx: Transaction,
  id: string,
): Promise<WorkOrder> {
  const found = await runtime.workOrders.loadWorkOrder(tx, id);
  if (found === undefined) throw new Error('a work order vanished inside its own transaction');
  return found;
}

/** The scope rows of one work order, as FIX-SVC-003's scope rules take them. */
export async function scopeHistoryOf(
  runtime: ServiceRuntime,
  tx: Transaction,
  workOrderId: string,
): Promise<ScopeHistory> {
  // One statement at a time on the caller's transaction. Under READ COMMITTED each statement sees
  // what was committed when it started, so a racing command can commit between the reads. The rows
  // that NAME versions (changes, confirmations) are read first and the append-only versions last:
  // every version a confirmation or change names was committed with it, so the later read finds it
  // and the history stays whole (`assertScopeHistory`). Read the other way, a scope confirmed
  // between the reads named a version the history lacked: a TypeError, a 500 to the racing loser
  // instead of its VERSION_CONFLICT (the FIX-VS-005 test 2c flake, 2026-12-02).
  const changes = await runtime.scopeChanges.listScopeChanges(tx, workOrderId);
  const confirmations = await runtime.workOrders.listScopeConfirmations(tx, workOrderId);
  const versions = await runtime.workOrders.listScopeVersions(tx, workOrderId);
  return Object.freeze({ versions, confirmations, changes });
}

// input checks at the edge: the repository's TypeError would be a 500 (FIX-SVC-001 D-22) -----------

export function text(value: unknown, field: string, max?: number): string {
  if (!isText(value, max)) throw requestInvalid([field]);
  return value;
}

/**
 * FIX-SVC-006 D-3, D-4: the optional `price` of a scope command, read from the wire (ADR-0018 M-8);
 * absent is no price, `null` is refused (review m4); anything else must satisfy every rule, or the request is invalid
 * with the field paths at fault. Never rounded, never defaulted.
 */
export function priceInput(value: unknown): ScopePrice | null {
  if (value === undefined) return null;
  // review m4: the contract field is optional, not nullable
  if (value === null) throw requestInvalid(['price']);
  const outcome = scopePriceFromWire(value);
  if (!outcome.ok) throw requestInvalid(outcome.fields);
  return outcome.price;
}

export function optionalText(value: unknown, field: string, max?: number): string | null {
  if (value === undefined || value === null) return null;
  return text(value, field, max);
}

export function instant(value: unknown, field: string): Date {
  if (!isDate(value)) throw requestInvalid([field]);
  return value;
}

export function optionalId(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  return readId(value, field);
}
