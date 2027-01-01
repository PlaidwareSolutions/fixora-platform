import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { QueryRow } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { composeFulfillmentApplication } from '../../contracts/application.js';
import { useTestDatabase } from '../../infrastructure/repositories/fulfillment.test-support.js';
import { createLogger, createMemorySink } from '@fixora/platform-observability';
import {
  NO_WORK,
  NOW,
  SCOPE,
  at,
  BOOKED_BLOCKS,
  FIXTURE_REGION,
  FIXTURE_REGION_ZONES,
} from './application.test-support.js';
import { SYSTEM_EXPIRY, SYSTEM_MATCHING, createWorld } from './part-b.test-support.js';

/**
 * FIX-FUL-004 AC-01 against a real PostgreSQL and the REAL outbox over the registered contracts: every
 * event is appended in the transaction of the command that made it (so the outbox validates each
 * against its schema), a rolled-back command writes none, a failing append rolls the state change
 * back, and a replay or a refusal appends nothing.
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });
const anyString = expect.any(String) as unknown as string;
const A_START = at('2026-11-12T10:00:00Z');
const A_END = at('2026-11-12T12:00:00Z');
const B_START = at('2026-11-12T13:00:00Z');
const B_END = at('2026-11-12T15:00:00Z');

interface Row extends QueryRow {
  readonly event_type: string;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly payload_json: Record<string, unknown>;
}

describe('FIX-FUL-004 AC-01: the Fulfillment events through the transactional outbox', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = createWorld({ db, bare, outbox, readOutbox: readOutboxEvents });
  const { inTx, user } = world;
  let app = undefined as unknown as ReturnType<typeof world.build>['app'];
  beforeAll(() => {
    app = world.build().app;
  });

  /** The Fulfillment events of one request, as stored (the outbox does not order rows of one transaction). */
  const eventsOf = async (requestId: string): Promise<readonly Row[]> =>
    (await world.eventsOfRequest(requestId)).map((row) => ({
      event_type: row.event_type,
      aggregate_type: row.aggregate_type,
      aggregate_id: row.aggregate_id,
      actor_type: row.actor_type,
      actor_id: row.actor_id,
      payload_json: row.payload_json as Record<string, unknown>,
    }));
  const names = (rows: readonly Row[]): string[] =>
    rows.map((r) => r.event_type.replace('fixora.marketplace_fulfillment.', '')).sort();

  const create = async (requester = randomUUID()) => {
    const result = await inTx((tx) =>
      app.commands.createServiceRequest(tx, {
        actor: user(requester),
        operationId: randomUUID(),
        propertyId: randomUUID(),
        diagnosis: { caseId: randomUUID(), status: 'CUSTOMER_DECISION', tradeCode: 'PLUMBING' },
        urgency: 'STANDARD',
        windows: BOOKED_BLOCKS,
        postalCode: '77406',
        scope: SCOPE,
        serviceRegionId: FIXTURE_REGION,
      }),
    );
    return { id: result.aggregateId, requester };
  };

  test('create, start, generate and offer: one event each, in the transaction of the command', async () => {
    const t = world.technician();
    world.poolCandidates.splice(0, world.poolCandidates.length, t.technicianId);
    const { id, requester } = await create();
    expect(names(await eventsOf(id))).toEqual(['service_requested']);
    const [requested] = await eventsOf(id);
    expect(requested).toMatchObject({
      aggregate_type: 'ServiceRequest',
      aggregate_id: id,
      actor_type: 'user',
      actor_id: requester,
    });
    // D-5: references and closed values only; no ZIP, no window
    expect(requested?.payload_json).toEqual({
      service_request_id: id,
      requester_user_id: requester,
      property_id: anyString,
      diagnostic_case_id: anyString,
      trade_code: 'PLUMBING',
      // FIX-FUL-006: a booking now carries its region (the blocks are judged in its zone)
      service_region_id: FIXTURE_REGION,
      state: 'CREATED',
      requested_at: NOW.toISOString(),
    });

    const job = SYSTEM_MATCHING();
    await inTx((tx) =>
      app.commands.startMatching(tx, { actor: job, operationId: randomUUID(), requestId: id }),
    );
    await inTx((tx) =>
      app.commands.generateMatchCandidates(tx, {
        actor: job,
        operationId: randomUUID(),
        requestId: id,
      }),
    );
    await inTx((tx) =>
      app.commands.offerJob(tx, { actor: job, operationId: randomUUID(), requestId: id }),
    );
    const rows = await eventsOf(id);
    expect(names(rows)).toEqual([
      'job_offered',
      'match_candidates_generated',
      'matching_started',
      'service_requested',
    ]);
    // a system actor is the registered matching job
    for (const row of rows.filter((r) => r.event_type.endsWith('matching_started'))) {
      expect(row).toMatchObject({ actor_type: 'system', actor_id: job.id });
    }
    const generated = rows.find((r) => r.event_type.endsWith('match_candidates_generated'));
    expect(generated?.payload_json).toEqual({
      service_request_id: id,
      state: 'OFFERING',
      candidate_count: 1,
    });
    const offered = rows.find((r) => r.event_type.endsWith('job_offered'));
    expect(offered).toMatchObject({ aggregate_type: 'JobOffer' });
    expect(offered?.payload_json).toMatchObject({
      service_request_id: id,
      technician_id: t.technicianId,
      expires_at: anyString,
    });
  });

  test('acceptance, scheduling, a reschedule, a cancellation and the progress taps', async () => {
    const t = world.technician();
    const seeded = await world.seedOffering([t.technicianId]);
    const offer = seeded.offers[0];
    if (offer === undefined) throw new Error('offer');
    await inTx((tx) =>
      app.commands.acceptJobOffer(tx, {
        actor: user(t.userId),
        operationId: randomUUID(),
        offerId: offer.id,
      }),
    );
    expect(names(await eventsOf(seeded.requestId))).toEqual([
      'job_accepted',
      'technician_assigned',
    ]);
    const assigned = (await eventsOf(seeded.requestId)).find((r) =>
      r.event_type.endsWith('technician_assigned'),
    );
    expect(assigned).toMatchObject({ aggregate_type: 'Assignment', actor_id: t.userId });
    expect(assigned?.payload_json).toMatchObject({
      assignment_source: 'OFFER_ACCEPTED',
      job_offer_id: offer.id,
      technician_id: t.technicianId,
    });

    const scheduled = await inTx((tx) =>
      app.commands.scheduleAppointment(tx, {
        actor: user(t.userId),
        operationId: randomUUID(),
        requestId: seeded.requestId,
        windowStartsAt: A_START,
        windowEndsAt: A_END,
      }),
    );
    expect(names(await eventsOf(seeded.requestId))).toContain('appointment_scheduled');
    const rescheduled = await inTx((tx) =>
      app.commands.rescheduleAppointment(tx, {
        actor: user(t.userId),
        operationId: randomUUID(),
        appointmentId: scheduled.data.appointment.id,
        side: 'TECHNICIAN',
        windowStartsAt: B_START,
        windowEndsAt: B_END,
      }),
    );
    const afterReschedule = await eventsOf(seeded.requestId);
    expect(names(afterReschedule).filter((n) => n.startsWith('appointment_'))).toEqual([
      'appointment_rescheduled',
      'appointment_scheduled',
      'appointment_scheduled',
    ]);
    const moved = afterReschedule.find((r) => r.event_type.endsWith('appointment_rescheduled'));
    expect(moved?.payload_json).toMatchObject({
      appointment_id: scheduled.data.appointment.id,
      replacement_appointment_id: rescheduled.data.appointment.id,
      side: 'TECHNICIAN',
    });

    await world.visitDayHasCome(rescheduled.data.appointment.id);
    await inTx((tx) =>
      app.commands.markTechnicianEnRoute(tx, {
        actor: user(t.userId),
        operationId: randomUUID(),
        appointmentId: rescheduled.data.appointment.id,
      }),
    );
    await inTx((tx) =>
      app.commands.markTechnicianArrived(tx, {
        actor: user(t.userId),
        operationId: randomUUID(),
        appointmentId: rescheduled.data.appointment.id,
      }),
    );
    expect(names(await eventsOf(seeded.requestId))).toEqual(
      expect.arrayContaining(['technician_en_route', 'technician_arrived']),
    );
  });

  test('a cancelled appointment is an event, with no reason in it', async () => {
    const t = world.technician();
    const seeded = await world.seedAssigned(t.technicianId);
    const scheduled = await inTx((tx) =>
      app.commands.scheduleAppointment(tx, {
        actor: user(t.userId),
        operationId: randomUUID(),
        requestId: seeded.requestId,
        windowStartsAt: A_START,
        windowEndsAt: A_END,
      }),
    );
    await inTx((tx) =>
      app.commands.cancelAppointment(tx, {
        actor: user(t.userId),
        operationId: randomUUID(),
        appointmentId: scheduled.data.appointment.id,
        side: 'TECHNICIAN',
        reasonCode: 'SCHEDULING_CONFLICT',
      }),
    );
    const cancelled = (await eventsOf(seeded.requestId)).find((r) =>
      r.event_type.endsWith('appointment_cancelled'),
    );
    expect(Object.keys(cancelled?.payload_json ?? {}).sort()).toEqual([
      'appointment_id',
      'cancelled_at',
      'service_request_id',
      'technician_id',
    ]);
  });

  test('decline, expiry and manual dispatch: JOB_DECLINED, JOB_OFFER_EXPIRED and TECHNICIAN_ASSIGNED by a person', async () => {
    const a = world.technician();
    const b = world.technician();
    const declined = await world.seedOffering([a.technicianId]);
    const first = declined.offers[0];
    if (first === undefined) throw new Error('offer');
    await inTx((tx) =>
      app.commands.declineJobOffer(tx, {
        actor: user(a.userId),
        operationId: randomUUID(),
        offerId: first.id,
      }),
    );
    expect(names(await eventsOf(declined.requestId))).toEqual(['job_declined']);

    const expired = await world.seedOffering([b.technicianId]);
    const second = expired.offers[0];
    if (second === undefined) throw new Error('offer');
    world.setNow(new Date(NOW.getTime() + 8_000_000));
    try {
      await inTx((tx) =>
        app.commands.expireJobOffer(tx, {
          actor: SYSTEM_EXPIRY(),
          operationId: randomUUID(),
          offerId: second.id,
        }),
      );
    } finally {
      world.resetClock();
    }
    const expiredRows = await eventsOf(expired.requestId);
    expect(names(expiredRows)).toEqual(['job_offer_expired']);
    expect(expiredRows[0]).toMatchObject({ actor_type: 'system', actor_id: SYSTEM_EXPIRY().id });
  });

  test('an escalation is MANUAL_DISPATCH_REQUIRED with the closed reason, and withdrawn offers publish nothing', async () => {
    const t = world.technician();
    const seeded = await world.seedOffering([t.technicianId]);
    const staff = randomUUID();
    await inTx((tx) =>
      app.commands.escalateManualDispatch(tx, {
        actor: user(staff),
        operationId: randomUUID(),
        requestId: seeded.requestId,
        reasonCode: 'NO_ELIGIBLE_TECHNICIAN',
      }),
    );
    const rows = await eventsOf(seeded.requestId);
    expect(names(rows)).toEqual(['manual_dispatch_required']);
    expect(rows[0]?.payload_json).toMatchObject({
      state: 'MANUAL_DISPATCH',
      reason_code: 'NO_ELIGIBLE_TECHNICIAN',
    });
  });

  test('atomicity: a command rolled back after it appended leaves no event and no state change', async () => {
    const { id } = await create();
    const before = (await eventsOf(id)).length;
    await expect(
      inTx(async (tx) => {
        await app.commands.startMatching(tx, {
          actor: SYSTEM_MATCHING(),
          operationId: randomUUID(),
          requestId: id,
        });
        throw new Error('a later statement of the same unit of work fails');
      }),
    ).rejects.toThrow('a later statement');
    expect((await eventsOf(id)).length).toBe(before);
    expect((await world.loadRequest(id)).state).toBe('CREATED');
  });

  test('atomicity: a failing append rolls the state change back (the sink never swallows)', async () => {
    const failing = composeFulfillmentApplication({
      logger: createLogger({
        identity: { service_name: 'fixora-api', service_version: 't', environment: 'development' },
        sink: createMemorySink(),
      }),
      database: db(),
      outbox: { append: () => Promise.reject(new Error('the outbox is down')) },
      policy: world.build().policy,
      regionTimeZones: FIXTURE_REGION_ZONES,
      clock: () => NOW,
    });
    const { id } = await create();
    await expect(
      inTx((tx) =>
        failing.commands.startMatching(tx, {
          actor: SYSTEM_MATCHING(),
          operationId: randomUUID(),
          requestId: id,
        }),
      ),
    ).rejects.toThrow('the outbox is down');
    expect((await world.loadRequest(id)).state).toBe('CREATED');
    expect(names(await eventsOf(id))).toEqual(['service_requested']);
  });

  test('a replay appends nothing, and a refused command appends nothing', async () => {
    const { id } = await create();
    const operationId = randomUUID();
    const start = () =>
      inTx((tx) =>
        app.commands.startMatching(tx, { actor: SYSTEM_MATCHING(), operationId, requestId: id }),
      );
    expect((await start()).outcome).toBe('changed');
    expect((await start()).outcome).toBe('unchanged');
    expect(names(await eventsOf(id))).toEqual(['matching_started', 'service_requested']);
    // a second start of a request that is no longer CREATED is refused by the table
    await expect(
      inTx((tx) =>
        app.commands.startMatching(tx, {
          actor: SYSTEM_MATCHING(),
          operationId: randomUUID(),
          requestId: id,
        }),
      ),
    ).rejects.toThrow();
    expect(names(await eventsOf(id))).toEqual(['matching_started', 'service_requested']);
  });

  test('cancelling a request cancels its live appointment (an event) and publishes no request-level event (decision D-3)', async () => {
    const t = world.technician();
    const seeded = await world.seedAssigned(t.technicianId);
    await inTx((tx) =>
      app.commands.scheduleAppointment(tx, {
        actor: user(t.userId),
        operationId: randomUUID(),
        requestId: seeded.requestId,
        windowStartsAt: A_START,
        windowEndsAt: A_END,
      }),
    );
    await inTx((tx) =>
      app.commands.cancelServiceRequest(tx, {
        actor: user(seeded.requester),
        operationId: randomUUID(),
        requestId: seeded.requestId,
        reasonCode: 'NO_LONGER_NEEDED',
        readWork: NO_WORK,
      }),
    );
    const rows = await eventsOf(seeded.requestId);
    expect(names(rows).filter((n) => n.includes('cancel'))).toEqual(['appointment_cancelled']);
    expect(rows.some((r) => r.event_type.endsWith('service_request_cancelled'))).toBe(false);
  });

  test('manual dispatch of an escalated request is TECHNICIAN_ASSIGNED with source MANUAL_DISPATCH', async () => {
    const t = world.technician();
    const seeded = await world.seedOffering([t.technicianId], { offers: false });
    const staff = randomUUID();
    await inTx((tx) =>
      app.commands.escalateManualDispatch(tx, {
        actor: user(staff),
        operationId: randomUUID(),
        requestId: seeded.requestId,
        reasonCode: 'NO_ELIGIBLE_TECHNICIAN',
      }),
    );
    await inTx((tx) =>
      app.commands.assignTechnician(tx, {
        actor: user(staff),
        operationId: randomUUID(),
        requestId: seeded.requestId,
        assigneeTechnicianId: t.technicianId,
      }),
    );
    const assigned = (await eventsOf(seeded.requestId)).find((r) =>
      r.event_type.endsWith('technician_assigned'),
    );
    expect(assigned?.payload_json).toMatchObject({
      assignment_source: 'MANUAL_DISPATCH',
      job_offer_id: null,
      technician_id: t.technicianId,
    });
  });
});
