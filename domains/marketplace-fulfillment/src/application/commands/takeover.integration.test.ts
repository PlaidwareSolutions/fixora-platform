import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/fulfillment.test-support.js';
import { NO_WORK, EVERY_ROW, at } from './application.test-support.js';
import { createWorld } from './part-b.test-support.js';

/**
 * FIX-FUL-008 (founder round 17, GAP-2) against a real PostgreSQL and the REAL outbox: the staff
 * takeover `ASSIGNED|SCHEDULED -> MANUAL_DISPATCH` withdraws the open offers, ends the assignment with
 * the end reason `STAFF_TAKEOVER`, cancels the visits not under way, records one decision, one
 * attempt and one audit row, publishes its events in its own transaction, and is then resolved by
 * `assignTechnician`; every refusal writes nothing.
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });
const A_START = at('2026-11-12T10:00:00Z');
const A_END = at('2026-11-12T12:00:00Z');

describe('FIX-FUL-008 GAP-2: the staff takeover', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = createWorld({ db, bare, outbox, readOutbox: readOutboxEvents });
  const { inTx, user } = world;
  let app = undefined as unknown as ReturnType<typeof world.build>['app'];
  beforeAll(() => {
    app = world.build().app;
  });
  const STAFF = randomUUID();

  const sql = async <R extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await db().transaction((tx) => tx.query(text, params as never[]))).rows as unknown as R[];

  /** Everything a takeover could write on the request (equal before and after = nothing written). */
  const fingerprint = async (requestId: string): Promise<string> =>
    JSON.stringify({
      request: await sql('SELECT state, version FROM fulfillment.service_requests WHERE id = $1', [
        requestId,
      ]),
      offers: await sql(
        'SELECT id, state FROM fulfillment.job_offers WHERE service_request_id = $1 ORDER BY id',
        [requestId],
      ),
      assignments: await sql(
        'SELECT id, ended_at, end_reason FROM fulfillment.assignments WHERE service_request_id = $1 ORDER BY id',
        [requestId],
      ),
      appointments: await sql(
        'SELECT id, state FROM fulfillment.appointments WHERE service_request_id = $1 ORDER BY id',
        [requestId],
      ),
      decisions: await sql(
        'SELECT count(*) AS n FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1',
        [requestId],
      ),
      attempts: await sql(
        'SELECT count(*) AS n FROM fulfillment.dispatch_attempts WHERE service_request_id = $1',
        [requestId],
      ),
      events: (await world.eventsOfRequest(requestId)).length,
    });

  const versionOf = async (requestId: string): Promise<number> =>
    (await world.loadRequest(requestId)).version;

  const takeOver = async (
    requestId: string,
    overrides: { readonly expectedVersion?: unknown; readonly reasonCode?: string } = {},
  ) =>
    inTx(async (tx) =>
      app.commands.takeOverServiceRequest(tx, {
        actor: user(STAFF),
        operationId: randomUUID(),
        requestId,
        expectedVersion:
          'expectedVersion' in overrides ? overrides.expectedVersion : await versionOf(requestId),
        reasonCode: overrides.reasonCode ?? 'ASSIGNED_TECHNICIAN_SUSPENDED',
      }),
    );

  /** An assigned request (through the offer), scheduled into window A (CONFIRMED). */
  async function scheduled() {
    const t = world.technician();
    const assigned = await world.seedAssigned(t.technicianId);
    const visit = await inTx((tx) =>
      app.commands.scheduleAppointment(tx, {
        actor: user(t.userId),
        operationId: randomUUID(),
        requestId: assigned.requestId,
        windowStartsAt: A_START,
        windowEndsAt: A_END,
      }),
    );
    await world.visitDayHasCome(visit.data.appointment.id);
    return { ...assigned, ...t, appointmentId: visit.data.appointment.id };
  }

  test('SCHEDULED: the request returns to a person, the assignment ends STAFF_TAKEOVER, the visit is cancelled; one decision, attempt, audit row and the events', async () => {
    const visit = await scheduled();
    const before = await world.loadRequest(visit.requestId);
    expect(before.state).toBe('SCHEDULED');
    const done = await takeOver(visit.requestId);
    expect(done.outcome).toBe('changed');
    expect(done.data.request).toMatchObject({ id: visit.requestId, state: 'MANUAL_DISPATCH' });
    expect(done.data.ended_assignment).toMatchObject({
      service_request_id: visit.requestId,
      end_reason: 'STAFF_TAKEOVER',
    });
    expect(done.data.ended_assignment.ended_at).not.toBeNull();
    expect(done.data.cancelled_appointment_ids).toEqual([visit.appointmentId]);
    expect(
      await sql<{ state: string }>('SELECT state FROM fulfillment.appointments WHERE id = $1', [
        visit.appointmentId,
      ]),
    ).toEqual([{ state: 'CANCELLED' }]);
    // the port Service Execution reads states why the assignment ended
    const context = await app.lookups.assignmentContext(done.data.ended_assignment.id);
    expect(context).toMatchObject({
      endReason: 'STAFF_TAKEOVER',
      serviceRequestState: 'MANUAL_DISPATCH',
    });
    expect(context?.endedAt).toBeInstanceOf(Date);

    const decisions = await sql<{ decision_code: string; reason_codes: string }>(
      `SELECT decision_code, reason_codes::text AS reason_codes FROM fulfillment.fulfillment_decisions
        WHERE service_request_id = $1 AND decision_code = 'MANUAL_DISPATCH'`,
      [visit.requestId],
    );
    expect(decisions).toEqual([
      {
        decision_code: 'MANUAL_DISPATCH',
        reason_codes: '{STAFF_TAKEOVER,ASSIGNED_TECHNICIAN_SUSPENDED}',
      },
    ]);
    expect(
      await sql(
        `SELECT mode, outcome_code FROM fulfillment.dispatch_attempts
          WHERE service_request_id = $1 AND outcome_code = 'ESCALATED_STAFF_TAKEOVER'`,
        [visit.requestId],
      ),
    ).toEqual([{ mode: 'MANUAL', outcome_code: 'ESCALATED_STAFF_TAKEOVER' }]);

    const audit = (await readAuditEvents(db(), { actorId: STAFF })).filter(
      (row) => row.resource_id === visit.requestId && row.action === 'service_request.take_over',
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor_type: 'user',
      reason: 'ASSIGNED_TECHNICIAN_SUSPENDED',
      before_summary: {
        state: 'SCHEDULED',
        version: before.version,
        assignment_id: done.data.ended_assignment.id,
        technician_id: visit.technicianId,
      },
      after_summary: {
        state: 'MANUAL_DISPATCH',
        ended_assignment_id: done.data.ended_assignment.id,
        end_reason: 'STAFF_TAKEOVER',
        cancelled_appointment_ids: [visit.appointmentId],
        authority: 'dispatch.assign',
      },
    });

    const events = await world.eventsOfRequest(visit.requestId);
    const manual = events.filter((e) => e.event_type.endsWith('.manual_dispatch_required'));
    expect(manual).toHaveLength(1);
    expect(manual[0]).toMatchObject({ actor_type: 'user', actor_id: STAFF });
    expect(manual[0]?.payload_json).toMatchObject({
      service_request_id: visit.requestId,
      state: 'MANUAL_DISPATCH',
      reason_code: 'STAFF_TAKEOVER',
      ended_assignment_id: done.data.ended_assignment.id,
      assignment_end_reason: 'STAFF_TAKEOVER',
    });
    const cancelled = events.filter((e) => e.event_type.endsWith('.appointment_cancelled'));
    expect(cancelled.map((e) => e.aggregate_id)).toEqual([visit.appointmentId]);

    // the request is listed for a person, with why
    const listed = (await app.queries.listOpenDispatchExceptions()).find(
      (e) => e.service_request_id === visit.requestId,
    );
    expect(listed).toMatchObject({ state: 'MANUAL_DISPATCH', reason: 'STAFF_TAKEOVER' });
  });

  test('FIX-OPSW-006 (G-OPSW-006-2): a request with an active technician is in no list; the single read gives its state and version, and the takeover accepts that version', async () => {
    const visit = await scheduled();
    const listed = async () =>
      (await app.queries.listOpenDispatchExceptions()).find(
        (e) => e.service_request_id === visit.requestId,
      );
    expect(await listed()).toBeUndefined();
    const stored = await world.loadRequest(visit.requestId);
    const read = await app.queries.getDispatchRequest(visit.requestId);
    // exactly these fields: no address, name, phone number, requester, property or case
    expect(read).toEqual({
      service_request_id: visit.requestId,
      state: 'SCHEDULED',
      state_changed_at: stored.stateChangedAt.toISOString(),
      trade_code: stored.tradeCode,
      postal_code: stored.postalCode,
      reason: expect.stringMatching(/^[A-Z][A-Z0-9_]*$/) as unknown,
      version: stored.version,
      // G-FUL-002-1 (Q7a): when staff tried to reach the homeowner; nobody tried here
      homeowner_contacts: [],
      // G-ID-009-4: what they said last; a question asked in the app would be named too
      homeowner_wish: 'NOT_SAID',
    });
    // a read writes nothing
    const before = await fingerprint(visit.requestId);
    await app.queries.getDispatchRequest(visit.requestId);
    expect(await fingerprint(visit.requestId)).toBe(before);

    const done = await takeOver(visit.requestId, {
      expectedVersion: read.version,
      reasonCode: 'CUSTOMER_REQUEST',
    });
    expect(done.outcome).toBe('changed');
    // now it is listed, and the list and the single read say the same
    const after = await app.queries.getDispatchRequest(visit.requestId);
    expect(after).toMatchObject({ state: 'MANUAL_DISPATCH', reason: 'STAFF_TAKEOVER' });
    // the list gives the same facts; only the single read adds what is known of the homeowner's wish
    expect({
      ...(await listed()),
      homeowner_contacts: [],
      homeowner_wish: 'NOT_SAID',
    }).toEqual(after);
  });

  test('FIX-OPSW-006: the single read refuses an unknown request and an id that is not one', async () => {
    expect((await appRejection(app.queries.getDispatchRequest(randomUUID()))).code).toBe(
      'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND',
    );
    expect((await appRejection(app.queries.getDispatchRequest('not-an-id'))).code).toBe(
      'FULFILLMENT_REQUEST_INVALID',
    );
  });

  test('the staff candidate list marks who was taken off, until they are assigned again; no other end and no other request marks anybody', async () => {
    const [one, two] = [world.technician(), world.technician()];
    const { requestId } = await world.seedAssigned(one.technicianId);
    const elsewhere = await world.seedAssigned(two.technicianId);
    const marked = async (id: string) =>
      (await app.queries.getMatchCandidates(id))
        .filter((c) => c.assignment_ended_by_takeover)
        .map((c) => c.technician_id)
        .sort();
    const assign = (technicianId: string) =>
      inTx((tx) =>
        app.commands.assignTechnician(tx, {
          actor: user(STAFF),
          operationId: randomUUID(),
          requestId,
          assigneeTechnicianId: technicianId,
        }),
      );
    expect(await marked(requestId)).toEqual([]);
    await takeOver(requestId);
    expect(await marked(requestId)).toEqual([one.technicianId]);
    // somebody else has the job now: the first one is still the one who was taken off
    await assign(two.technicianId);
    expect(await marked(requestId)).toEqual([one.technicianId]);
    await takeOver(requestId);
    expect(await marked(requestId)).toEqual([one.technicianId, two.technicianId].sort());
    // assigned again on purpose, the mark goes; taken off again, it is back
    await assign(one.technicianId);
    expect(await marked(requestId)).toEqual([two.technicianId]);
    await takeOver(requestId);
    expect(await marked(requestId)).toEqual([one.technicianId, two.technicianId].sort());
    // the same technician on another request is not marked there, nor when that request is cancelled
    expect(await marked(elsewhere.requestId)).toEqual([]);
    await sql(
      "UPDATE fulfillment.assignments SET ended_at = now(), end_reason = 'REQUEST_CANCELLED' WHERE service_request_id = $1",
      [elsewhere.requestId],
    );
    expect(await marked(elsewhere.requestId)).toEqual([]);
  });

  test('then assignTechnician assigns another eligible technician; the displaced technician reads and does nothing, the new one schedules', async () => {
    const visit = await scheduled();
    await takeOver(visit.requestId);
    const next = world.technician();
    const assigned = await inTx((tx) =>
      app.commands.assignTechnician(tx, {
        actor: user(STAFF),
        operationId: randomUUID(),
        requestId: visit.requestId,
        assigneeTechnicianId: next.technicianId,
      }),
    );
    expect(assigned.data.request.state).toBe('ASSIGNED');
    expect(assigned.data.assignment.end_reason).toBeNull();
    // the displaced technician: no list item, no single read, no command
    expect(
      (await app.queries.listMyAssignments(visit.userId, EVERY_ROW, { limit: 50 })).assignments,
    ).toEqual([]);
    expect(
      (
        await appRejection(
          app.queries.getTechnicianAppointment(visit.userId, visit.appointmentId, new Set()),
        )
      ).code,
    ).toBe('FULFILLMENT_ACTOR_NOT_PERMITTED');
    expect(
      (
        await appRejection(
          inTx((tx) =>
            app.commands.cancelAppointment(tx, {
              actor: user(visit.userId),
              operationId: randomUUID(),
              appointmentId: visit.appointmentId,
              side: 'TECHNICIAN',
              reasonCode: 'OTHER',
            }),
          ),
        )
      ).code,
    ).toBe('FULFILLMENT_ACTOR_NOT_PERMITTED');
    // the new technician sets a visit time through the same command
    const job = (
      await app.queries.listMyAssignments(next.userId, EVERY_ROW, { limit: 50 })
    ).assignments.find((a) => a.service_request_id === visit.requestId);
    expect(job?.can_schedule).toBe(true);
    const rescheduled = await inTx((tx) =>
      app.commands.scheduleAppointment(tx, {
        actor: user(next.userId),
        operationId: randomUUID(),
        requestId: visit.requestId,
        windowStartsAt: A_START,
        windowEndsAt: A_END,
      }),
    );
    expect(rescheduled.outcome).toBe('created');
    expect((await world.loadRequest(visit.requestId)).state).toBe('SCHEDULED');
    // the old assignment still says why it ended; the new one is live
    expect(
      await sql<{ technician_id: string; end_reason: string | null }>(
        'SELECT technician_id, end_reason FROM fulfillment.assignments WHERE service_request_id = $1 ORDER BY assigned_at',
        [visit.requestId],
      ),
    ).toEqual([
      { technician_id: visit.technicianId, end_reason: 'STAFF_TAKEOVER' },
      { technician_id: next.technicianId, end_reason: null },
    ]);
  });

  test('ASSIGNED with no visit yet: taken over, nothing to cancel', async () => {
    const t = world.technician();
    const assigned = await world.seedAssigned(t.technicianId);
    const done = await takeOver(assigned.requestId);
    expect(done.data.request.state).toBe('MANUAL_DISPATCH');
    expect(done.data.cancelled_appointment_ids).toEqual([]);
    expect(done.data.ended_assignment.end_reason).toBe('STAFF_TAKEOVER');
  });

  test('every open offer of the request is withdrawn (round 17: "the assignment and open offers withdrawn")', async () => {
    const a = world.technician();
    const b = world.technician();
    const seeded = await world.seedOffering([a.technicianId, b.technicianId]);
    const first = seeded.offers.find((o) => o.technicianId === a.technicianId);
    const second = seeded.offers.find((o) => o.technicianId === b.technicianId);
    if (first === undefined || second === undefined) throw new Error('offers');
    await inTx((tx) =>
      app.commands.acceptJobOffer(tx, {
        actor: user(a.userId),
        operationId: randomUUID(),
        offerId: first.id,
      }),
    );
    // the accept withdrew the other offer; an offer still open on an assigned request is a state no
    // command path leaves today, so it is written as data to prove the takeover's own withdrawal
    expect((await world.loadRequest(seeded.requestId)).state).toBe('ASSIGNED');
    const open = randomUUID();
    await sql(
      `INSERT INTO fulfillment.job_offers (id, match_candidate_id, service_request_id, technician_id, state, offered_at, expires_at)
       SELECT $1, o.match_candidate_id, o.service_request_id, o.technician_id, 'OFFERED', now(), now() + interval '2 hours'
         FROM fulfillment.job_offers o WHERE o.id = $2`,
      [open, second.id],
    );
    await takeOver(seeded.requestId);
    const offers = await world.offersOf(seeded.requestId);
    expect(offers.find((o) => o.id === first.id)?.state).toBe('ACCEPTED');
    expect(offers.find((o) => o.id === open)?.state).toBe('WITHDRAWN');
  });

  test('a cancellation ends the assignment with REQUEST_CANCELLED, and the port says so', async () => {
    const visit = await scheduled();
    await inTx((tx) =>
      app.commands.cancelServiceRequest(tx, {
        actor: user(visit.requester),
        operationId: randomUUID(),
        requestId: visit.requestId,
        reasonCode: 'NO_LONGER_NEEDED',
        readWork: NO_WORK,
      }),
    );
    const [row] = await sql<{ id: string; end_reason: string }>(
      'SELECT id, end_reason FROM fulfillment.assignments WHERE service_request_id = $1',
      [visit.requestId],
    );
    expect(row?.end_reason).toBe('REQUEST_CANCELLED');
    expect((await app.lookups.assignmentContext(row?.id ?? ''))?.endReason).toBe(
      'REQUEST_CANCELLED',
    );
  });

  test('G-FUL-002-1: the homeowner cannot cancel the request on the way, after the arrival or after the work; nothing is written', async () => {
    const visit = await scheduled();
    const cancel = (operationId = randomUUID()) =>
      inTx((tx) =>
        app.commands.cancelServiceRequest(tx, {
          actor: user(visit.requester),
          operationId,
          requestId: visit.requestId,
          reasonCode: 'NO_LONGER_NEEDED',
          readWork: NO_WORK,
        }),
      );
    const move = (name: 'markTechnicianEnRoute' | 'markTechnicianArrived') =>
      inTx((tx) =>
        app.commands[name](tx, {
          actor: user(visit.userId),
          operationId: randomUUID(),
          appointmentId: visit.appointmentId,
        }),
      );
    const refusedUnchanged = async (when: string) => {
      const before = await fingerprint(visit.requestId);
      const refused = await appRejection(cancel());
      expect([refused.code, refused.status, refused.details], when).toEqual([
        'FULFILLMENT_PRECONDITION_NOT_MET',
        409,
        { precondition: 'VISIT_UNDER_WAY', next_step: 'CONTACT_FIXORA' },
      ]);
      expect(await fingerprint(visit.requestId), when).toBe(before);
    };
    await move('markTechnicianEnRoute');
    await refusedUnchanged('on the way');
    await move('markTechnicianArrived');
    await refusedUnchanged('arrived');
    // after the work: Service Execution's completion ends the assignment, the visit stays ARRIVED
    await sql(
      "UPDATE fulfillment.assignments SET ended_at = now(), end_reason = 'WORK_COMPLETED', version = version + 1 WHERE service_request_id = $1",
      [visit.requestId],
    );
    await refusedUnchanged('after the work');
    // a stranger learns nothing about the visit
    const stranger = await appRejection(
      inTx((tx) =>
        app.commands.cancelServiceRequest(tx, {
          actor: user(randomUUID()),
          operationId: randomUUID(),
          requestId: visit.requestId,
          reasonCode: 'NO_LONGER_NEEDED',
          readWork: NO_WORK,
        }),
      ),
    );
    expect(stranger.code).toBe('FULFILLMENT_ACTOR_NOT_PERMITTED');
  });

  test('G-FUL-002-1: before the technician sets out the request is cancelled as before, and the same operation repeated later answers the same', async () => {
    const visit = await scheduled();
    const operationId = randomUUID();
    const cancel = () =>
      inTx((tx) =>
        app.commands.cancelServiceRequest(tx, {
          actor: user(visit.requester),
          operationId,
          requestId: visit.requestId,
          reasonCode: 'NO_LONGER_NEEDED',
          readWork: NO_WORK,
        }),
      );
    const done = await cancel();
    expect([done.outcome, done.data.request.state]).toEqual(['changed', 'CANCELLED']);
    const after = await fingerprint(visit.requestId);
    expect(after).toContain('CANCELLED');
    // the technician who sets out too late is refused
    const late = await appRejection(
      inTx((tx) =>
        app.commands.markTechnicianEnRoute(tx, {
          actor: user(visit.userId),
          operationId: randomUUID(),
          appointmentId: visit.appointmentId,
        }),
      ),
    );
    expect(late.code).toMatch(/^FULFILLMENT_/);
    const again = await cancel();
    expect([again.outcome, again.data.request.state]).toEqual(['unchanged', 'CANCELLED']);
    expect(await fingerprint(visit.requestId)).toBe(after);
  });

  test('refusals write nothing: a stale version, a wrong state, a visit under way, an unknown request, a bad reason or version', async () => {
    const visit = await scheduled();
    const before = await fingerprint(visit.requestId);
    const version = await versionOf(visit.requestId);
    expect(
      (await appRejection(takeOver(visit.requestId, { expectedVersion: version - 1 }))).code,
    ).toBe('VERSION_CONFLICT');
    expect((await appRejection(takeOver(visit.requestId, { reasonCode: 'free text' }))).code).toBe(
      'FULFILLMENT_REQUEST_INVALID',
    );
    // founder round 34 item 4 (G-OPSW-006-1 A): a well-formed code outside the approved list
    expect((await appRejection(takeOver(visit.requestId, { reasonCode: 'OTHER' }))).code).toBe(
      'FULFILLMENT_REQUEST_INVALID',
    );
    for (const expectedVersion of [0, 1.5, '3', null]) {
      expect(
        (await appRejection(takeOver(visit.requestId, { expectedVersion }))).code,
        String(expectedVersion),
      ).toBe('FULFILLMENT_REQUEST_INVALID');
    }
    expect((await appRejection(takeOver(randomUUID(), { expectedVersion: 1 }))).code).toBe(
      'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND',
    );
    expect(await fingerprint(visit.requestId)).toBe(before);

    // OD-FUL-008-01: a visit under way is refused, whatever the request state
    await inTx((tx) =>
      app.commands.markTechnicianEnRoute(tx, {
        actor: user(visit.userId),
        operationId: randomUUID(),
        appointmentId: visit.appointmentId,
      }),
    );
    const underWay = await fingerprint(visit.requestId);
    const refused = await appRejection(takeOver(visit.requestId));
    expect([refused.code, refused.details]).toEqual([
      'FULFILLMENT_PRECONDITION_NOT_MET',
      { precondition: 'VISIT_UNDER_WAY' },
    ]);
    expect(await fingerprint(visit.requestId)).toBe(underWay);

    // a request still being matched, or already back with a person, has no takeover edge
    const t = world.technician();
    const offering = await world.seedOffering([t.technicianId]);
    const offeringPrint = await fingerprint(offering.requestId);
    expect((await appRejection(takeOver(offering.requestId))).code).toBe(
      'FULFILLMENT_INVALID_STATE_TRANSITION',
    );
    expect(await fingerprint(offering.requestId)).toBe(offeringPrint);
  });

  test('G-FUL-002-3: a person who is not independent of the job is refused, also when they only proposed or approved it; nothing is written', async () => {
    const visit = await scheduled();
    const colleague = world.technician();
    world.parties.companyOf.set(colleague.technicianId, world.companyOf(visit.technicianId));
    const member = randomUUID();
    world.parties.companiesOf.set(member, [world.companyOf(visit.technicianId)]);
    const neighbour = randomUUID();
    const { propertyId, requesterUserId } = await world.loadRequest(visit.requestId);
    world.parties.homesOf.set(neighbour, [propertyId]);
    const before = await fingerprint(visit.requestId);
    const by = async (actor: string, alsoDecidedBy?: readonly string[]) =>
      inTx(async (tx) =>
        app.commands.takeOverServiceRequest(tx, {
          actor: user(actor),
          operationId: randomUUID(),
          requestId: visit.requestId,
          expectedVersion: await versionOf(visit.requestId),
          reasonCode: 'SCHEDULE_AT_RISK',
          ...(alsoDecidedBy === undefined ? {} : { alsoDecidedBy }),
        }),
      );
    for (const tied of [colleague.userId, member, visit.userId, neighbour, requesterUserId]) {
      expect((await appRejection(by(tied))).code).toBe('FULFILLMENT_ACTOR_NOT_PERMITTED');
      expect((await appRejection(by(STAFF, [randomUUID(), tied]))).code).toBe(
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
      );
    }
    for (const fact of [
      'technician',
      'organizationIdsOfUser',
      'isTechnicianOfContractor',
      'propertyIdsOfUser',
    ] as const) {
      world.parties.down.add(fact);
      try {
        expect((await appRejection(by(STAFF))).code).toBe('FULFILLMENT_PORT_UNAVAILABLE');
      } finally {
        world.parties.down.clear();
      }
    }
    expect(await fingerprint(visit.requestId)).toBe(before);
    expect((await by(STAFF, [randomUUID()])).data.request.state).toBe('MANUAL_DISPATCH');
  });

  test('a second takeover with a new key is refused (no edge out of MANUAL_DISPATCH); a replay of the same operation answers the same and writes nothing', async () => {
    const visit = await scheduled();
    const operationId = randomUUID();
    const version = await versionOf(visit.requestId);
    const run = () =>
      inTx((tx) =>
        app.commands.takeOverServiceRequest(tx, {
          actor: user(STAFF),
          operationId,
          requestId: visit.requestId,
          expectedVersion: version,
          reasonCode: 'ASSIGNED_TECHNICIAN_SUSPENDED',
        }),
      );
    const first = await run();
    const after = await fingerprint(visit.requestId);
    const replay = await run();
    expect(replay.outcome).toBe('unchanged');
    expect(replay.data).toEqual(first.data);
    expect(await fingerprint(visit.requestId)).toBe(after);
    const again = await appRejection(takeOver(visit.requestId));
    expect(again.code).toBe('FULFILLMENT_INVALID_STATE_TRANSITION');
    expect(await fingerprint(visit.requestId)).toBe(after);
  });
});
