import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Database, Transaction } from '@fixora/platform-database';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { createOutbox } from '@fixora/platform-outbox';

import { HOMEOWNER_WINDOW, SCOPE, at } from './application.test-support.js';
import { SYSTEM_MATCHING, type World, createWorld } from './part-b.test-support.js';

/**
 * Shared helpers of the FIX-FUL-005 proving suites (domain level). Test-only: excluded from the
 * build. A world over a real PostgreSQL with a REAL outbox, the cast of actor kinds of plan D-2, and
 * readers of what a command may have written (the fingerprint of plan D-4, audit rows, decisions).
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
export const proofOutbox = createOutbox({
  contracts: loadEventContracts({ repositoryRoot: root }),
});

export function proofWorld(env: {
  readonly db: () => Database;
  readonly bare: <T>(work: (tx: Transaction) => Promise<T>) => Promise<T>;
  /** `readOutboxEvents` of `@fixora/platform-outbox/testing`, injected by the test file (that entry is test-only). */
  readonly readOutbox: NonNullable<Parameters<typeof createWorld>[0]['readOutbox']>;
}): World {
  return createWorld({ ...env, outbox: proofOutbox });
}

/** Every actor kind of the matrix that is a user: ids only. */
export interface Cast {
  readonly requester: string;
  readonly otherHomeowner: string;
  readonly staff: string;
  readonly administrator: string;
}
export const cast = (): Cast => ({
  requester: randomUUID(),
  otherHomeowner: randomUUID(),
  staff: randomUUID(),
  administrator: randomUUID(),
});

export const countRows =
  (db: () => Database) =>
  async (sql: string, params: unknown[] = []): Promise<number> =>
    Number(
      (await db().transaction((tx) => tx.query<{ n: string }>(sql, params as never[]))).rows[0]?.n,
    );

export interface AuditRow extends Record<string, unknown> {
  readonly actor_type: string;
  readonly actor_id: string;
  readonly action: string;
  readonly resource_type: string;
  readonly resource_id: string;
  readonly reason: string | null;
  readonly before_summary: Record<string, unknown> | null;
  readonly after_summary: Record<string, unknown> | null;
  readonly request_id: string | null;
  readonly correlation_id: string | null;
}

export const auditOf =
  (db: () => Database) =>
  async (resourceId: string): Promise<readonly AuditRow[]> =>
    (
      await db().transaction((tx) =>
        tx.query<AuditRow>(
          `SELECT actor_type, actor_id, action, resource_type, resource_id, reason, before_summary,
                  after_summary, request_id, correlation_id
             FROM platform.audit_events WHERE resource_id = $1 ORDER BY occurred_at, audit_id`,
          [resourceId],
        ),
      )
    ).rows;

/**
 * What a request may have written, scoped to one request id and everything that hangs off it
 * (plan D-4): states and versions of the request, its offers, candidates, assignments and
 * appointments, plus the counts of the append-only tables and the audit rows. Equal before and
 * after = nothing was written.
 */
export const fingerprint =
  (db: () => Database) =>
  async (requestId: string): Promise<string> => {
    const rows = await db().transaction(async (tx) => {
      const q = async (text: string) => (await tx.query(text, [requestId])).rows;
      return {
        request: await q('SELECT state, version FROM fulfillment.service_requests WHERE id = $1'),
        offers: await q(
          'SELECT id, state, version FROM fulfillment.job_offers WHERE service_request_id = $1 ORDER BY id',
        ),
        candidates: await q(
          'SELECT id, eligibility_result, withdrawn_at FROM fulfillment.match_candidates WHERE service_request_id = $1 ORDER BY id',
        ),
        assignments: await q(
          'SELECT id, ended_at FROM fulfillment.assignments WHERE service_request_id = $1 ORDER BY id',
        ),
        appointments: await q(
          'SELECT id, state, version FROM fulfillment.appointments WHERE service_request_id = $1 ORDER BY id',
        ),
        decisions: await q(
          'SELECT count(*) AS n FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1',
        ),
        attempts: await q(
          'SELECT count(*) AS n FROM fulfillment.dispatch_attempts WHERE service_request_id = $1',
        ),
        operations: await q(
          'SELECT count(*) AS n FROM fulfillment.aggregate_operations WHERE aggregate_id = $1',
        ),
        audit: await q('SELECT count(*) AS n FROM platform.audit_events WHERE resource_id = $1'),
      };
    });
    return JSON.stringify(rows);
  };

export { HOMEOWNER_WINDOW, SCOPE };

export const A_START = at('2026-11-12T10:00:00Z');
export const A_END = at('2026-11-12T12:00:00Z');

/** One fresh request with the technicians and ids of its fixture (a cell of a matrix has its own). */
export interface Ctx {
  readonly requestId: string;
  readonly requester: string;
  readonly offeredTech: { technicianId: string; userId: string };
  readonly otherTech: { technicianId: string; userId: string };
  readonly offerId?: string;
  readonly candidateId?: string;
  readonly appointmentId?: string;
}

/** The states a proving suite needs a request in, built through the commands and the world's seeds. */
export function createFixtures(world: World, app: () => ReturnType<World['build']>['app']) {
  const { inTx, user } = world;
  const technicians = () => ({ offeredTech: world.technician(), otherTech: world.technician() });

  const offering = async (offers = true): Promise<Ctx> => {
    const t = technicians();
    const seeded = await world.seedOffering([t.offeredTech.technicianId], { offers });
    return {
      ...t,
      requestId: seeded.requestId,
      requester: seeded.requester,
      ...(seeded.offers[0] === undefined ? {} : { offerId: seeded.offers[0].id }),
    };
  };
  const manual = async (): Promise<Ctx> => {
    const ctx = await offering();
    await inTx((tx) =>
      app().commands.escalateManualDispatch(tx, {
        actor: SYSTEM_MATCHING(),
        operationId: randomUUID(),
        requestId: ctx.requestId,
        reasonCode: 'TEST_ESCALATION',
      }),
    );
    return ctx;
  };
  const assigned = async (): Promise<Ctx> => {
    const t = technicians();
    const seeded = await world.seedAssigned(t.offeredTech.technicianId);
    return { ...t, requestId: seeded.requestId, requester: seeded.requester };
  };
  const scheduled = async (): Promise<Ctx> => {
    const ctx = await assigned();
    const result = await inTx((tx) =>
      app().commands.scheduleAppointment(tx, {
        actor: user(ctx.offeredTech.userId),
        operationId: randomUUID(),
        requestId: ctx.requestId,
        windowStartsAt: A_START,
        windowEndsAt: A_END,
      }),
    );
    return { ...ctx, appointmentId: result.data.appointment.id };
  };
  const created = async (): Promise<Ctx> => {
    const t = technicians();
    const requester = randomUUID();
    const made = await inTx((tx) =>
      app().commands.createServiceRequest(tx, {
        actor: user(requester),
        operationId: randomUUID(),
        propertyId: randomUUID(),
        diagnosis: { caseId: randomUUID(), status: 'CUSTOMER_DECISION', tradeCode: 'PLUMBING' },
        urgency: 'STANDARD',
        windows: [HOMEOWNER_WINDOW],
        postalCode: '77406',
        scope: { geography: {} },
      }),
    );
    return { ...t, requestId: made.aggregateId, requester };
  };
  const matching = async (): Promise<Ctx> => {
    const ctx = await created();
    await inTx((tx) =>
      app().commands.startMatching(tx, {
        actor: SYSTEM_MATCHING(),
        operationId: randomUUID(),
        requestId: ctx.requestId,
      }),
    );
    world.poolCandidates.length = 0;
    world.poolCandidates.push(ctx.offeredTech.technicianId);
    return ctx;
  };
  return { technicians, offering, manual, assigned, scheduled, created, matching };
}
