import { randomUUID } from 'node:crypto';

import type { Database, Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';

import type { ServiceApplication } from '../../contracts/application.js';
import {
  CONDITIONS,
  type Party,
  type World,
  op,
  user,
  TEST_PRICE,
} from './application.test-support.js';

/**
 * Shared fixtures of the FIX-SVC-005 proving suites (test-only; plan D-1, D-4). A stage builder that
 * drives a work order through the REAL commands to the state a cell needs, and the nothing-written
 * fingerprint of one work order. The `/testing` readers of the platform (audit rows, outbox rows) are
 * passed in by the suites, because only test files may import a `/testing` entry.
 */

/** The twelve `service` tables that hang off a work order (migrations 0053, 0057 and FIX-HO-014 Part 3's). */
export const CHILD_TABLES = Object.freeze([
  'technician_findings',
  'scope_versions',
  'scope_confirmations',
  'scope_changes',
  'work_tasks',
  'installed_parts',
  'completion_evidence',
  'technician_completions',
  'customer_signoffs',
  'service_outcomes',
  'rejection_path_choices',
  // FIX-HO-014 Part 3: the homeowner's statements of a problem
  'customer_concerns',
]);

export interface Readers {
  readonly audit: (
    actorId: string,
  ) => Promise<readonly { readonly resource_id: string | null; readonly action: string }[]>;
  readonly outbox: (aggregateId: string) => Promise<readonly { readonly event_type: string }[]>;
}

export interface Change {
  readonly id: string;
  readonly version: number;
  readonly proposed_scope_version_id: string;
}

export interface Staged {
  readonly party: Party;
  readonly workOrderId: string;
  readonly change?: Change;
  readonly evidenceId?: string;
  readonly scopeVersionId?: string;
}

export type Stage =
  | 'CREATED'
  | 'TECH_REVIEW'
  | 'ARRIVED'
  | 'IN_PROGRESS'
  | 'SCOPE_CHANGE_PENDING'
  | 'CUSTOMER_REJECTED'
  | 'REJECTED_WITH_CHOICE'
  | 'EVIDENCE_REQUESTED'
  | 'COMPLETED';

/** A unit of work as a request has it: the audit row needs its correlation. */
export function inTxOf(db: () => Database) {
  return <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      db().transaction(work),
    );
}

export function stagesOf(input: {
  readonly app: () => ServiceApplication;
  readonly world: () => World;
  readonly inTx: <T>(work: (tx: Transaction) => Promise<T>) => Promise<T>;
  readonly staffUserId: string;
}) {
  const { app, world, inTx, staffUserId } = input;
  const tech = (party: Party, workOrderId: string, extra: Record<string, unknown> = {}) =>
    ({ actor: user(party.technicianUserId), operationId: op(), workOrderId, ...extra }) as never;

  /** Drives a work order of `party` (whose live appointment is ARRIVED) to `stage`. */
  async function stage(party: Party, target: Stage): Promise<Staged> {
    const commands = app().commands;
    const made = await inTx((tx) =>
      commands.createWorkOrder(tx, {
        actor: user(staffUserId),
        operationId: op(),
        assignmentId: party.assignmentId,
      }),
    );
    const id = made.aggregateId;
    if (target === 'CREATED') return { party, workOrderId: id };
    await inTx((tx) => commands.acceptWorkOrder(tx, tech(party, id)));
    if (target === 'TECH_REVIEW') return { party, workOrderId: id };
    const confirmed = await inTx((tx) =>
      commands.confirmScope(
        tx,
        tech(party, id, { workDescription: 'Clear the drain.', price: TEST_PRICE }),
      ),
    );
    const scopeVersionId = (confirmed.data.scope_version as { id: string }).id;
    if (target === 'ARRIVED') return { party, workOrderId: id, scopeVersionId };
    await inTx((tx) => commands.startWork(tx, tech(party, id)));
    if (target === 'IN_PROGRESS') return { party, workOrderId: id, scopeVersionId };
    if (target === 'EVIDENCE_REQUESTED' || target === 'COMPLETED') {
      const asked = await inTx((tx) =>
        commands.requestCompletionEvidenceUpload(
          tx,
          tech(party, id, { evidenceKind: 'AFTER', contentType: 'image/jpeg', sizeBytes: 10 }),
        ),
      );
      const evidenceId = (asked.data.evidence as { id: string }).id;
      world().store.put(`work-orders/${id}/after/${evidenceId}`, {
        contentType: 'image/jpeg',
        sizeBytes: 10,
      });
      if (target === 'EVIDENCE_REQUESTED') {
        return { party, workOrderId: id, scopeVersionId, evidenceId };
      }
      await inTx((tx) => commands.attachCompletionEvidence(tx, tech(party, id, { evidenceId })));
      const before = world().policyValues;
      world().policyValues = CONDITIONS;
      try {
        await inTx((tx) => commands.completeWork(tx, tech(party, id)));
      } finally {
        world().policyValues = before;
      }
      return { party, workOrderId: id, scopeVersionId, evidenceId };
    }
    const requested = await inTx((tx) =>
      commands.requestScopeChange(
        tx,
        tech(party, id, {
          workDescription: 'Clear the drain and replace the trap.',
          price: TEST_PRICE,
        }),
      ),
    );
    const change = requested.data.scope_change as Change;
    if (target === 'SCOPE_CHANGE_PENDING')
      return { party, workOrderId: id, scopeVersionId, change };
    await inTx((tx) =>
      commands.rejectScopeChange(tx, {
        actor: user(party.homeownerUserId),
        operationId: op(),
        workOrderId: id,
        scopeChangeId: change.id,
        expectedChangeVersion: change.version,
        proposedScopeVersionId: change.proposed_scope_version_id,
      }),
    );
    if (target === 'CUSTOMER_REJECTED') return { party, workOrderId: id, scopeVersionId, change };
    await inTx((tx) =>
      commands.recordRejectionPathChoice(tx, tech(party, id, { choice: 'RESUME' })),
    );
    return { party, workOrderId: id, scopeVersionId, change };
  }

  /** The same input as a plain record, for suites that extend it (the operation id of a replay). */
  const techInput = (
    party: Party,
    workOrderId: string,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    actor: user(party.technicianUserId),
    operationId: op(),
    workOrderId,
    ...extra,
  });

  return { stage, tech, techInput };
}

/**
 * Everything a command could have written for one work order (plan D-4): the work order, its
 * eleven child tables, the operation keys of it and its children, its audit rows (read per actor
 * through the platform's reader) and the outbox events of it and its children. Equal before and
 * after a call means the call wrote nothing.
 */
export async function fingerprint(
  db: () => Database,
  readers: Readers,
  workOrderId: string,
  actors: readonly string[],
): Promise<string> {
  return db().transaction(async (tx) => {
    const one = async (text: string, params: readonly unknown[]) =>
      (await tx.query(text, params as never)).rows;
    const workOrder = await one(
      'SELECT state, version, state_changed_at FROM service.work_orders WHERE id = $1',
      [workOrderId],
    );
    const children: Record<string, unknown> = {};
    const ids: string[] = [workOrderId];
    for (const table of CHILD_TABLES) {
      const rows = await one(
        `SELECT * FROM service.${table} WHERE work_order_id = $1 ORDER BY id`,
        [workOrderId],
      );
      children[table] = rows;
      for (const row of rows) ids.push(String((row as { id: unknown }).id));
    }
    const operations = await one(
      'SELECT aggregate_type, aggregate_id, operation_id, command FROM service.aggregate_operations WHERE aggregate_id = ANY($1::uuid[]) ORDER BY aggregate_type, aggregate_id, operation_id',
      [ids],
    );
    const audit = (await Promise.all(actors.map((actor) => readers.audit(actor))))
      .flat()
      .filter((row) => row.resource_id !== null && ids.includes(row.resource_id))
      .map((row) => `${String(row.resource_id)}:${row.action}`)
      .sort();
    const outbox = (await Promise.all(ids.map((id) => readers.outbox(id))))
      .flat()
      .map((row) => row.event_type)
      .sort();
    return JSON.stringify({ workOrder, children, operations, audit, outbox });
  });
}

export async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    if (error instanceof TypeError) return 'TypeError';
    // a provider failure that is not an AppError: refused, but with no stable code of the domain
    if (error instanceof Error) return `ERROR:${error.message}`;
    throw error;
  }
  return 'OK';
}
