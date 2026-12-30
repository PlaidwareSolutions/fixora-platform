import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { LOCATION_CAPTURE_DECIDED } from '../../domain/value-objects/decisions.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/fulfillment.test-support.js';
import { appointmentRepository } from '../../infrastructure/repositories/appointment-repository.js';
import { assignmentRepository } from '../../infrastructure/repositories/assignment-repository.js';
import { matchCandidateRepository } from '../../infrastructure/repositories/match-candidate-repository.js';
import {
  ALL,
  CHICAGO_REGION,
  EVERY_ROW,
  FIXTURE,
  NOW,
  at,
  householdViewer,
} from './application.test-support.js';
import { SYSTEM_EXPIRY, SYSTEM_MATCHING, createWorld } from './part-b.test-support.js';

/**
 * FIX-FUL-002 Part B against a real PostgreSQL: acceptance, assignment, appointments and the
 * queries, through the commands (plan sections 3, 5 and 14). The concurrency battery is in
 * `concurrency.integration.test.ts`.
 */
const A_START = at('2026-11-12T10:00:00Z');
const A_END = at('2026-11-12T12:00:00Z');
const B_START = at('2026-11-12T13:00:00Z');
const B_END = at('2026-11-12T15:00:00Z');
const C_START = at('2026-11-12T15:00:00Z');
const C_END = at('2026-11-12T17:00:00Z');

describe('FIX-FUL-002 Part B: offers, assignment and appointments', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = createWorld({ db, bare });
  const { inTx, user } = world;
  let app = undefined as unknown as ReturnType<typeof world.build>['app'];
  beforeAll(() => {
    app = world.build().app;
  });

  const accept = (userId: string, offerId: string, instance = app) =>
    inTx((tx) =>
      instance.commands.acceptJobOffer(tx, {
        actor: user(userId),
        operationId: randomUUID(),
        offerId,
      }),
    );
  const schedule = (userId: string, requestId: string, start = A_START, end = A_END) =>
    inTx((tx) =>
      app.commands.scheduleAppointment(tx, {
        actor: user(userId),
        operationId: randomUUID(),
        requestId,
        windowStartsAt: start,
        windowEndsAt: end,
      }),
    );
  const countRows = async (sql: string, params: unknown[] = []): Promise<number> =>
    Number(
      (await db().transaction((tx) => tx.query<{ n: string }>(sql, params as never[]))).rows[0]?.n,
    );

  // ---- AcceptJobOffer --------------------------------------------------------------------------

  describe('AcceptJobOffer', () => {
    test('accepts and assigns in one transaction; the offer view is area level only', async () => {
      const t = world.technician();
      const other = world.technician();
      const seeded = await world.seedOffering([t.technicianId, other.technicianId]);
      const [mine, sibling] = seeded.offers;
      if (mine === undefined || sibling === undefined) throw new Error('offers');
      world.records.length = 0;
      const result = await accept(t.userId, mine.id);
      expect(result.outcome).toBe('changed');
      expect(result.data.offer.state).toBe('ACCEPTED');
      expect(result.data.assignment.ended_at).toBeNull();
      // area level only: no property, case, requester, address or name (guard G-7)
      expect(Object.keys(result.data.offer).sort()).toEqual([
        'availability_windows',
        'expires_at',
        'id',
        'offered_at',
        'postal_code',
        'service_region_id',
        'service_request_id',
        'state',
        'trade_code',
        'version',
      ]);
      expect(Object.keys(result.data.assignment).sort()).toEqual([
        'assigned_at',
        'availability_windows',
        'ended_at',
        'id',
        'postal_code',
        'service_region_id',
        'service_request_id',
        'trade_code',
        'version',
      ]);
      const request = await world.loadRequest(seeded.requestId);
      expect(request.state).toBe('ASSIGNED');
      const offers = await world.offersOf(seeded.requestId);
      expect(offers.map((o) => o.state).sort()).toEqual(['ACCEPTED', 'WITHDRAWN']);
      // the transitions reach the sink: accept, the sibling's withdrawal, the assignment
      expect(
        world.records
          .flat()
          .map((r) => r.operation)
          .sort(),
      ).toEqual(['acceptOffer', 'assignRequest', 'withdrawOffer']);
      // the freshness decision is recorded against the request
      const decisions = await countRows(
        "SELECT count(*) AS n FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1 AND policy_name = 'fulfillment.eligibility-freshness'",
        [seeded.requestId],
      );
      expect(decisions).toBe(1);
    });

    test('a retry by the same technician returns the prior result and writes nothing more', async () => {
      const t = world.technician();
      const seeded = await world.seedOffering([t.technicianId]);
      const offer = seeded.offers[0];
      if (offer === undefined) throw new Error('offer');
      const first = await accept(t.userId, offer.id);
      world.records.length = 0;
      const again = await accept(t.userId, offer.id);
      expect(again.outcome).toBe('unchanged');
      expect(again.data.assignment.id).toBe(first.data.assignment.id);
      expect(world.records).toHaveLength(0);
      expect(
        await countRows(
          'SELECT count(*) AS n FROM fulfillment.assignments WHERE service_request_id = $1',
          [seeded.requestId],
        ),
      ).toBe(1);
    });

    test("another technician's offer and an unknown offer answer alike; a non-technician is refused", async () => {
      const t = world.technician();
      const stranger = world.technician();
      const seeded = await world.seedOffering([t.technicianId]);
      const offer = seeded.offers[0];
      if (offer === undefined) throw new Error('offer');
      const foreign = await appRejection(accept(stranger.userId, offer.id));
      const unknown = await appRejection(accept(stranger.userId, randomUUID()));
      const nobody = await appRejection(accept(randomUUID(), offer.id));
      expect([foreign.code, unknown.code, nobody.code]).toEqual([
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
      ]);
      expect((await world.loadRequest(seeded.requestId)).state).toBe('OFFERING');
    });

    test('a request-body actor cannot exist: the technician comes from the identity port only', async () => {
      const t = world.technician();
      const seeded = await world.seedOffering([t.technicianId]);
      const offer = seeded.offers[0];
      if (offer === undefined) throw new Error('offer');
      // a technician id in the input is not part of the command: the user is resolved by the port
      const error = await appRejection(
        inTx((tx) =>
          app.commands.acceptJobOffer(tx, {
            actor: user(randomUUID()),
            operationId: randomUUID(),
            offerId: offer.id,
            // @ts-expect-error a technician id in the input is not part of the command
            technicianId: t.technicianId,
          }),
        ),
      );
      expect(error.code).toBe('FULFILLMENT_ACTOR_NOT_PERMITTED');
    });

    test('an eligibility answer older than the decided freshness is refused for review, nothing is written (OD-W4-14)', async () => {
      const t = world.technician();
      const seeded = await world.seedOffering([t.technicianId]);
      const offer = seeded.offers[0];
      if (offer === undefined) throw new Error('offer');
      world.findingOverride.set(t.technicianId, (request) => ({
        technicianId: t.technicianId,
        serviceRequestId: request.serviceRequestId,
        outcome: 'ELIGIBLE',
        blocks: [],
        evaluatedAt: new Date(
          NOW.getTime() -
            (FIXTURE['fulfillment.eligibility-freshness'].eligibilityFindingMaxAgeSeconds + 1) *
              1000,
        ),
      }));
      const error = await appRejection(accept(t.userId, offer.id));
      expect(error.code).toBe('FULFILLMENT_ELIGIBILITY_STALE');
      expect(error.details).toMatchObject({ ops_review: true });
      expect((await world.loadRequest(seeded.requestId)).state).toBe('OFFERING');
      expect(
        await countRows(
          'SELECT count(*) AS n FROM fulfillment.assignments WHERE service_request_id = $1',
          [seeded.requestId],
        ),
      ).toBe(0);
      world.findingOverride.delete(t.technicianId);
    });

    test('an ineligible, unknown or unreadable eligibility answer is refused and nothing is written', async () => {
      const t = world.technician();
      const seeded = await world.seedOffering([t.technicianId]);
      const offer = seeded.offers[0];
      if (offer === undefined) throw new Error('offer');
      world.findingOverride.set(t.technicianId, (request) => ({
        technicianId: t.technicianId,
        serviceRequestId: request.serviceRequestId,
        outcome: 'INELIGIBLE',
        blocks: ['CREDENTIAL'],
        evaluatedAt: NOW,
      }));
      expect((await appRejection(accept(t.userId, offer.id))).code).toBe(
        'FULFILLMENT_NOT_ELIGIBLE',
      );
      world.findingOverride.set(t.technicianId, () => new Error('source down'));
      expect((await appRejection(accept(t.userId, offer.id))).code).toBe(
        'FULFILLMENT_ELIGIBILITY_UNDETERMINED',
      );
      world.findingOverride.set(t.technicianId, () => null);
      expect((await appRejection(accept(t.userId, offer.id))).code).toBe(
        'FULFILLMENT_ELIGIBILITY_UNDETERMINED',
      );
      // a finding for another request is no answer
      world.findingOverride.set(t.technicianId, () => ({
        technicianId: t.technicianId,
        serviceRequestId: randomUUID(),
        outcome: 'ELIGIBLE',
        blocks: [],
        evaluatedAt: NOW,
      }));
      expect((await appRejection(accept(t.userId, offer.id))).code).toBe(
        'FULFILLMENT_ELIGIBILITY_UNDETERMINED',
      );
      world.findingOverride.delete(t.technicianId);
      expect((await world.loadRequest(seeded.requestId)).state).toBe('OFFERING');
      expect(
        await countRows(
          'SELECT count(*) AS n FROM fulfillment.assignments WHERE service_request_id = $1',
          [seeded.requestId],
        ),
      ).toBe(0);
    });

    test('no active freshness policy, or an unreadable policy source, refuses (fail closed)', async () => {
      const t = world.technician();
      const seeded = await world.seedOffering([t.technicianId]);
      const offer = seeded.offers[0];
      if (offer === undefined) throw new Error('offer');
      const withoutFreshness: Record<string, unknown> = { ...ALL };
      delete withoutFreshness['fulfillment.eligibility-freshness'];
      const none = world.build({ active: withoutFreshness });
      expect((await appRejection(accept(t.userId, offer.id, none.app))).code).toBe(
        'FULFILLMENT_ELIGIBILITY_UNDETERMINED',
      );
      const noPolicy = world.build({ active: {} });
      expect((await appRejection(accept(t.userId, offer.id, noPolicy.app))).code).toBe(
        'FULFILLMENT_ELIGIBILITY_UNDETERMINED',
      );
      expect((await world.loadRequest(seeded.requestId)).state).toBe('OFFERING');
    });

    test('an expired offer cannot be accepted', async () => {
      const t = world.technician();
      const seeded = await world.seedOffering([t.technicianId]);
      const offer = seeded.offers[0];
      if (offer === undefined) throw new Error('offer');
      world.setNow(new Date(NOW.getTime() + 7_200_001));
      try {
        // the finding is stamped at the new clock, so only the offer's own expiry refuses
        const error = await appRejection(accept(t.userId, offer.id));
        expect(error.code).toBe('FULFILLMENT_OFFER_EXPIRED');
      } finally {
        world.resetClock();
      }
    });
  });

  // ---- Decline, expire, withdraw ---------------------------------------------------------------

  describe('DeclineJobOffer, ExpireJobOffer, WithdrawJobOffer', () => {
    test('a technician declines their own offer; it cannot then be accepted', async () => {
      const t = world.technician();
      const seeded = await world.seedOffering([t.technicianId]);
      const offer = seeded.offers[0];
      if (offer === undefined) throw new Error('offer');
      const declined = await inTx((tx) =>
        app.commands.declineJobOffer(tx, {
          actor: user(t.userId),
          operationId: randomUUID(),
          offerId: offer.id,
        }),
      );
      expect(declined.data.offer.state).toBe('DECLINED');
      expect((await appRejection(accept(t.userId, offer.id))).code).toBe(
        'FULFILLMENT_INVALID_STATE_TRANSITION',
      );
      const other = world.technician();
      expect(
        (
          await appRejection(
            inTx((tx) =>
              app.commands.declineJobOffer(tx, {
                actor: user(other.userId),
                operationId: randomUUID(),
                offerId: offer.id,
              }),
            ),
          )
        ).code,
      ).toBe('FULFILLMENT_ACTOR_NOT_PERMITTED');
    });

    test('an offer is expired only by the registered expiry job and only after its time', async () => {
      const t = world.technician();
      const seeded = await world.seedOffering([t.technicianId]);
      const offer = seeded.offers[0];
      if (offer === undefined) throw new Error('offer');
      const expire = (actor: unknown) =>
        inTx((tx) =>
          app.commands.expireJobOffer(tx, { actor, operationId: randomUUID(), offerId: offer.id }),
        );
      expect((await appRejection(expire(SYSTEM_EXPIRY()))).code).toBe(
        'FULFILLMENT_OFFER_NOT_EXPIRED',
      );
      await expect(expire(user(randomUUID()))).rejects.toThrow(TypeError);
      await expect(expire(SYSTEM_MATCHING())).rejects.toThrow(TypeError);
      world.setNow(new Date(NOW.getTime() + 7_200_000));
      try {
        const done = await expire(SYSTEM_EXPIRY());
        expect(done.data.offer.state).toBe('EXPIRED');
      } finally {
        world.resetClock();
      }
    });

    test('an open offer is withdrawn by the internal command; a closed one is refused', async () => {
      const t = world.technician();
      const seeded = await world.seedOffering([t.technicianId]);
      const offer = seeded.offers[0];
      if (offer === undefined) throw new Error('offer');
      const withdraw = () =>
        inTx((tx) =>
          app.commands.withdrawJobOffer(tx, {
            actor: SYSTEM_MATCHING(),
            operationId: randomUUID(),
            offerId: offer.id,
            reasonCode: 'ADMISSION_WITHDRAWN',
          }),
        );
      expect((await withdraw()).data.offer.state).toBe('WITHDRAWN');
      expect((await appRejection(withdraw())).code).toBe('FULFILLMENT_INVALID_STATE_TRANSITION');
    });
  });

  // ---- AssignTechnician and withdrawAdmission ---------------------------------------------------

  describe('AssignTechnician and withdrawAdmission', () => {
    const toManual = async (technicians: string[]) => {
      const seeded = await world.seedOffering(technicians);
      await inTx((tx) =>
        app.commands.escalateManualDispatch(tx, {
          actor: SYSTEM_MATCHING(),
          operationId: randomUUID(),
          requestId: seeded.requestId,
          reasonCode: 'NO_ELIGIBLE_TECHNICIAN',
        }),
      );
      return seeded;
    };
    const assign = (staff: string, requestId: string, technicianId: string) =>
      inTx((tx) =>
        app.commands.assignTechnician(tx, {
          actor: user(staff),
          operationId: randomUUID(),
          requestId,
          assigneeTechnicianId: technicianId,
        }),
      );

    test('staff assign an eligible technician in manual dispatch; the same eligibility check applies', async () => {
      const t = world.technician();
      const seeded = await toManual([t.technicianId]);
      const result = await assign(randomUUID(), seeded.requestId, t.technicianId);
      expect(result.data.request.state).toBe('ASSIGNED');
      expect(result.data.assignment.ended_at).toBeNull();
      expect(
        await countRows(
          "SELECT count(*) AS n FROM fulfillment.dispatch_attempts WHERE service_request_id = $1 AND outcome_code = 'MANUAL_ASSIGNED' AND mode = 'MANUAL'",
          [seeded.requestId],
        ),
      ).toBe(1);
    });

    test('a technician with no admission is admitted by the dispatch; an ineligible one is refused and nothing is written', async () => {
      const t = world.technician();
      const fresh = world.technician();
      const bad = world.technician();
      const seeded = await toManual([t.technicianId]);
      world.findingOverride.set(bad.technicianId, (request) => ({
        technicianId: bad.technicianId,
        serviceRequestId: request.serviceRequestId,
        outcome: 'INELIGIBLE',
        blocks: ['INSURANCE'],
        evaluatedAt: NOW,
      }));
      const before = await countRows(
        'SELECT count(*) AS n FROM fulfillment.match_candidates WHERE service_request_id = $1',
        [seeded.requestId],
      );
      expect(
        (await appRejection(assign(randomUUID(), seeded.requestId, bad.technicianId))).code,
      ).toBe('FULFILLMENT_NOT_ELIGIBLE');
      expect(
        await countRows(
          'SELECT count(*) AS n FROM fulfillment.match_candidates WHERE service_request_id = $1',
          [seeded.requestId],
        ),
      ).toBe(before);
      expect((await world.loadRequest(seeded.requestId)).state).toBe('MANUAL_DISPATCH');
      const ok = await assign(randomUUID(), seeded.requestId, fresh.technicianId);
      expect(ok.data.request.state).toBe('ASSIGNED');
      expect(
        await countRows(
          'SELECT count(*) AS n FROM fulfillment.match_candidates WHERE service_request_id = $1',
          [seeded.requestId],
        ),
      ).toBe(before + 1);
    });

    test('a staff member who is the technician is refused (OD-SEC-H-S1-01), and only a request in manual dispatch can be assigned', async () => {
      const t = world.technician();
      const seeded = await toManual([t.technicianId]);
      expect((await appRejection(assign(t.userId, seeded.requestId, t.technicianId))).code).toBe(
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
      );
      expect((await world.loadRequest(seeded.requestId)).state).toBe('MANUAL_DISPATCH');
      const offering = await world.seedOffering([t.technicianId]);
      const error = await appRejection(assign(randomUUID(), offering.requestId, t.technicianId));
      // the rule's own refusal for a request that is not in manual dispatch
      expect(error.code).toBe('FULFILLMENT_PRECONDITION_NOT_MET');
      expect(error.details).toMatchObject({ precondition: 'REQUEST_NOT_MANUAL_DISPATCH' });
    });

    test('withdrawAdmission saves the request claim first, withdraws the open offers and the admission, and refuses an assigned one', async () => {
      const t = world.technician();
      const seeded = await world.seedOffering([t.technicianId]);
      const candidate = (
        await inTx((tx) => matchCandidateRepository.listCandidates(tx, seeded.requestId))
      )[0];
      if (candidate === undefined) throw new Error('candidate');
      const before = await world.loadRequest(seeded.requestId);
      const result = await inTx((tx) =>
        app.commands.withdrawAdmission(tx, {
          actor: SYSTEM_MATCHING(),
          operationId: randomUUID(),
          requestId: seeded.requestId,
          candidateId: candidate.id,
          reasonCode: 'ELIGIBILITY_LOST',
        }),
      );
      expect(result.data.withdrawnOffers).toBe(1);
      expect((await world.loadRequest(seeded.requestId)).version).toBeGreaterThan(before.version);
      expect((await world.offersOf(seeded.requestId)).map((o) => o.state)).toEqual(['WITHDRAWN']);
      expect(
        (await inTx((tx) => matchCandidateRepository.listCandidates(tx, seeded.requestId)))[0]
          ?.withdrawnAt,
      ).not.toBeNull();

      const assigned = await world.seedAssigned(world.technician().technicianId);
      const active = await inTx((tx) =>
        assignmentRepository.loadActiveAssignment(tx, assigned.requestId),
      );
      expect(
        (
          await appRejection(
            inTx((tx) =>
              app.commands.withdrawAdmission(tx, {
                actor: SYSTEM_MATCHING(),
                operationId: randomUUID(),
                requestId: assigned.requestId,
                candidateId: active?.matchCandidateId ?? randomUUID(),
                reasonCode: 'ELIGIBILITY_LOST',
              }),
            ),
          )
        ).code,
      ).toBe('FULFILLMENT_ACTIVE_ASSIGNMENT_EXISTS');
    });
  });

  // ---- Appointments -----------------------------------------------------------------------------

  describe('ScheduleAppointment, RescheduleAppointment, CancelAppointment and progress', () => {
    test('the technician picks the policy-length window inside one homeowner window and their availability; it is confirmed at once', async () => {
      const t = world.technician();
      const assigned = await world.seedAssigned(t.technicianId);
      world.records.length = 0;
      const result = await schedule(t.userId, assigned.requestId);
      expect(result.data.appointment.state).toBe('CONFIRMED');
      expect(result.data.appointment.window_starts_at).toBe(A_START.toISOString());
      expect((await world.loadRequest(assigned.requestId)).state).toBe('SCHEDULED');
      expect(world.records.flat().map((r) => `${r.aggregate}:${r.operation}`)).toEqual([
        'ServiceRequest:scheduleRequest',
        'Appointment:scheduleAppointment',
        'Appointment:confirmAppointment',
      ]);
      expect(Object.keys(result.data.appointment).sort()).toEqual([
        'id',
        'service_request_id',
        'state',
        'version',
        'window_ends_at',
        'window_starts_at',
      ]);
    });

    test('a window that is not the decided length, is outside the homeowner windows or the technician availability, or is in the past is refused', async () => {
      const t = world.technician();
      const assigned = await world.seedAssigned(t.technicianId);
      const reasonOf = async (start: Date, end: Date): Promise<unknown> =>
        (await appRejection(schedule(t.userId, assigned.requestId, start, end))).details?.reason;
      expect(await reasonOf(A_START, new Date(A_END.getTime() + 60_000))).toBe('LENGTH');
      expect(await reasonOf(at('2026-11-12T07:00:00Z'), at('2026-11-12T09:00:00Z'))).toBe(
        'OUTSIDE_HOMEOWNER_WINDOWS',
      );
      world.availability.set(t.technicianId, [
        { startsAt: at('2026-11-12T10:00:00Z'), endsAt: at('2026-11-12T11:00:00Z') },
      ]);
      expect(await reasonOf(A_START, A_END)).toBe('OUTSIDE_TECHNICIAN_AVAILABILITY');
      world.availability.set(t.technicianId, [
        { startsAt: at('2026-11-09T00:00:00Z'), endsAt: at('2026-11-13T00:00:00Z') },
      ]);
      world.setNow(at('2026-11-12T11:00:00Z'));
      try {
        expect(await reasonOf(A_START, A_END)).toBe('IN_THE_PAST');
      } finally {
        world.resetClock();
      }
      expect((await world.loadRequest(assigned.requestId)).state).toBe('ASSIGNED');
    });

    test('the arrival length is policy data: a different decided length is the one enforced', async () => {
      const t = world.technician();
      const assigned = await world.seedAssigned(t.technicianId);
      const ninety = world.build({
        active: {
          ...ALL,
          'fulfillment.scheduling': {
            ...FIXTURE['fulfillment.scheduling'],
            arrivalWindowMinutes: 90,
          },
        },
      });
      const attempt = (start: Date, end: Date) =>
        inTx((tx) =>
          ninety.app.commands.scheduleAppointment(tx, {
            actor: user(t.userId),
            operationId: randomUUID(),
            requestId: assigned.requestId,
            windowStartsAt: start,
            windowEndsAt: end,
          }),
        );
      expect((await appRejection(attempt(A_START, A_END))).details?.reason).toBe('LENGTH');
      const ok = await attempt(A_START, new Date(A_START.getTime() + 90 * 60_000));
      expect(ok.data.appointment.state).toBe('CONFIRMED');
    });

    test('another technician, and an unassigned request, answer alike; no policy refuses booking', async () => {
      const t = world.technician();
      const stranger = world.technician();
      const assigned = await world.seedAssigned(t.technicianId);
      expect((await appRejection(schedule(stranger.userId, assigned.requestId))).code).toBe(
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
      );
      const offering = await world.seedOffering([t.technicianId]);
      expect((await appRejection(schedule(t.userId, offering.requestId))).code).toBe(
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
      );
      const noPolicy = world.build({ active: {} });
      const error = await appRejection(
        inTx((tx) =>
          noPolicy.app.commands.scheduleAppointment(tx, {
            actor: user(t.userId),
            operationId: randomUUID(),
            requestId: assigned.requestId,
            windowStartsAt: A_START,
            windowEndsAt: A_END,
          }),
        ),
      );
      expect(error.code).toBe('FULFILLMENT_BOOKING_POLICY_UNAVAILABLE');
    });

    test('one technician cannot hold two overlapping appointments across requests; the database holds it too (G-8)', async () => {
      const t = world.technician();
      const first = await world.seedAssigned(t.technicianId);
      const second = await world.seedAssigned(t.technicianId);
      await schedule(t.userId, first.requestId, A_START, A_END);
      expect((await appRejection(schedule(t.userId, second.requestId, A_START, A_END))).code).toBe(
        'FULFILLMENT_APPOINTMENT_OVERLAP',
      );
      // windows that touch at an instant do not overlap
      const adjacent = await schedule(
        t.userId,
        second.requestId,
        A_END,
        new Date(A_END.getTime() + 7_200_000),
      );
      expect(adjacent.data.appointment.state).toBe('CONFIRMED');
      // a direct insert that bypasses the command is rejected by the exclusion constraint
      const rows = await inTx((tx) =>
        assignmentRepository.loadActiveAssignment(tx, first.requestId),
      );
      if (rows === undefined) throw new Error('assignment');
      const error = await appRejection(
        inTx(async (tx) => {
          const created = await appointmentRepository.createAppointment(tx, {
            serviceRequestId: first.requestId,
            assignmentId: rows.id,
          });
          return appointmentRepository.saveAppointment(tx, {
            id: created.id,
            state: 'SCHEDULED',
            windowStartsAt: new Date(A_START.getTime() + 60_000),
            windowEndsAt: new Date(A_END.getTime() - 60_000),
            version: created.version,
          });
        }),
      );
      expect(error.code).toBe('FULFILLMENT_APPOINTMENT_OVERLAP');
    });

    test('each side reschedules up to the decided allowance, counted per side; the next is refused with the support referral', async () => {
      const t = world.technician();
      const assigned = await world.seedAssigned(t.technicianId);
      const first = await schedule(t.userId, assigned.requestId, A_START, A_END);
      const resched = (
        side: 'HOMEOWNER' | 'TECHNICIAN',
        appointmentId: string,
        start: Date,
        end: Date,
      ) =>
        inTx((tx) =>
          app.commands.rescheduleAppointment(tx, {
            actor: user(side === 'HOMEOWNER' ? assigned.requester : t.userId),
            operationId: randomUUID(),
            appointmentId,
            side,
            windowStartsAt: start,
            windowEndsAt: end,
          }),
        );
      const one = await resched('TECHNICIAN', first.data.appointment.id, B_START, B_END);
      const two = await resched('TECHNICIAN', one.data.appointment.id, C_START, C_END);
      expect(two.data.appointment.state).toBe('CONFIRMED');
      expect(
        (await appRejection(resched('TECHNICIAN', two.data.appointment.id, A_START, A_END))).code,
      ).toBe('FULFILLMENT_RESCHEDULE_LIMIT');
      // the homeowner's own allowance is untouched
      const mine = await resched(
        'HOMEOWNER',
        two.data.appointment.id,
        at('2026-11-12T10:00:00Z'),
        at('2026-11-12T12:00:00Z'),
      );
      expect(mine.data.appointment.state).toBe('CONFIRMED');
      expect(
        await countRows(
          "SELECT count(*) AS n FROM fulfillment.appointment_reschedules WHERE service_request_id = $1 AND side = 'TECHNICIAN'",
          [assigned.requestId],
        ),
      ).toBe(2);
    });

    test('a homeowner other than the requester, and a technician other than the assigned one, cannot reschedule or cancel', async () => {
      const t = world.technician();
      const stranger = world.technician();
      const assigned = await world.seedAssigned(t.technicianId);
      const appointment = (await schedule(t.userId, assigned.requestId)).data.appointment;
      const attempt = (userId: string, side: 'HOMEOWNER' | 'TECHNICIAN') =>
        inTx((tx) =>
          app.commands.cancelAppointment(tx, {
            actor: user(userId),
            operationId: randomUUID(),
            appointmentId: appointment.id,
            side,
            reasonCode: 'SCHEDULING_CONFLICT',
          }),
        );
      expect((await appRejection(attempt(randomUUID(), 'HOMEOWNER'))).code).toBe(
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
      );
      expect((await appRejection(attempt(stranger.userId, 'TECHNICIAN'))).code).toBe(
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
      );
      expect((await appRejection(attempt(t.userId, 'HOMEOWNER'))).code).toBe(
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
      );
      const done = await attempt(assigned.requester, 'HOMEOWNER');
      expect(done.data.appointment.state).toBe('CANCELLED');
      // the outcome is recorded, nothing is applied (OD-W4-10 A)
      expect(
        await countRows(
          "SELECT count(*) AS n FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1 AND decision_code = 'APPOINTMENT_CANCELLED'",
          [assigned.requestId],
        ),
      ).toBe(1);
      // a new window can then be booked: the request stays SCHEDULED
      expect(
        (await schedule(t.userId, assigned.requestId, B_START, B_END)).data.appointment.state,
      ).toBe('CONFIRMED');
    });

    test('the assigned technician goes en route then arrives; no one else, no out-of-order move, and an en-route appointment cannot be cancelled', async () => {
      const t = world.technician();
      const stranger = world.technician();
      const assigned = await world.seedAssigned(t.technicianId);
      const appointment = (await schedule(t.userId, assigned.requestId)).data.appointment;
      await world.visitDayHasCome(appointment.id);
      const go = (userId: string, kind: 'markTechnicianEnRoute' | 'markTechnicianArrived') =>
        inTx((tx) =>
          app.commands[kind](tx, {
            actor: user(userId),
            operationId: randomUUID(),
            appointmentId: appointment.id,
          }),
        );
      expect((await appRejection(go(stranger.userId, 'markTechnicianEnRoute'))).code).toBe(
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
      );
      expect((await appRejection(go(t.userId, 'markTechnicianArrived'))).code).toBe(
        'FULFILLMENT_INVALID_STATE_TRANSITION',
      );
      expect((await go(t.userId, 'markTechnicianEnRoute')).data.appointment.state).toBe('EN_ROUTE');
      expect(
        (
          await appRejection(
            inTx((tx) =>
              app.commands.cancelAppointment(tx, {
                actor: user(t.userId),
                operationId: randomUUID(),
                appointmentId: appointment.id,
                side: 'TECHNICIAN',
                reasonCode: 'OTHER',
              }),
            ),
          )
        ).code,
      ).toBe('FULFILLMENT_INVALID_STATE_TRANSITION');
      expect((await go(t.userId, 'markTechnicianArrived')).data.appointment.state).toBe('ARRIVED');
    });

    test('ConfirmAppointment (internal) confirms a scheduled appointment of the assigned technician', async () => {
      const t = world.technician();
      const assigned = await world.seedAssigned(t.technicianId);
      const appointment = (await schedule(t.userId, assigned.requestId)).data.appointment;
      // already confirmed by the schedule: confirming again is an invalid transition
      expect(
        (
          await appRejection(
            inTx((tx) =>
              app.commands.confirmAppointment(tx, {
                actor: user(t.userId),
                operationId: randomUUID(),
                appointmentId: appointment.id,
              }),
            ),
          )
        ).code,
      ).toBe('FULFILLMENT_INVALID_STATE_TRANSITION');
    });

    test('UpdateOperationalLocation refuses, writes nothing and never reads the body (G-9)', async () => {
      const t = world.technician();
      expect(LOCATION_CAPTURE_DECIDED).toBe(false);
      const error = await appRejection(
        inTx((tx) =>
          app.commands.updateOperationalLocation(tx, {
            actor: user(t.userId),
            operationId: randomUUID(),
          }),
        ),
      );
      expect(error.code).toBe('FULFILLMENT_LOCATION_CAPTURE_NOT_DECIDED');
      expect(
        await countRows('SELECT count(*) AS n FROM fulfillment.technician_operational_locations'),
      ).toBe(0);
      // a non-technician is refused before the capture refusal
      expect(
        (
          await appRejection(
            inTx((tx) =>
              app.commands.updateOperationalLocation(tx, {
                actor: user(randomUUID()),
                operationId: randomUUID(),
              }),
            ),
          )
        ).code,
      ).toBe('FULFILLMENT_ACTOR_NOT_PERMITTED');
    });
  });

  // ---- Queries ----------------------------------------------------------------------------------

  describe('the assignment-context lookup Service Execution reads (FIX-SVC-002 D-12)', () => {
    test('an assignment, its end and its live appointment; a reschedule moves the live one; unknown is undefined', async () => {
      const t = world.technician();
      const assigned = await world.seedAssigned(t.technicianId);
      const assignment = await inTx((tx) =>
        assignmentRepository.loadActiveAssignment(tx, assigned.requestId),
      );
      if (assignment === undefined) throw new Error('no assignment');
      expect(await app.lookups.assignmentContext(assignment.id)).toEqual({
        assignmentId: assignment.id,
        serviceRequestId: assigned.requestId,
        technicianId: t.technicianId,
        assignedAt: assignment.assignedAt,
        endedAt: null,
        // FIX-FUL-008: null while live
        endReason: null,
        serviceRequestState: 'ASSIGNED',
        liveAppointment: null,
      });
      const first = await schedule(t.userId, assigned.requestId, A_START, A_END);
      expect((await app.lookups.assignmentContext(assignment.id))?.liveAppointment).toEqual({
        appointmentId: first.data.appointment.id,
        state: 'CONFIRMED',
      });
      const moved = await inTx((tx) =>
        app.commands.rescheduleAppointment(tx, {
          actor: user(t.userId),
          operationId: randomUUID(),
          appointmentId: first.data.appointment.id,
          side: 'TECHNICIAN',
          windowStartsAt: B_START,
          windowEndsAt: B_END,
        }),
      );
      expect((await app.lookups.assignmentContext(assignment.id))?.liveAppointment).toEqual({
        appointmentId: moved.data.appointment.id,
        state: 'CONFIRMED',
      });
      // FIX-COM-005 box 4: only a visit at which the technician arrived is one, whatever happened later
      expect(await app.lookups.arrivedVisitsOfAssignment(assignment.id)).toEqual([]);
      const arrivedAt = new Date(A_START);
      await inTx((tx) =>
        tx.query(
          `UPDATE fulfillment.appointments SET state = 'ARRIVED', en_route_at = $2, arrived_at = $2
            WHERE id = $1`,
          [moved.data.appointment.id, arrivedAt],
        ),
      );
      expect(await app.lookups.arrivedVisitsOfAssignment(assignment.id)).toEqual([
        { appointmentId: moved.data.appointment.id, arrivedAt },
      ]);
      expect(await app.lookups.arrivedVisitsOfAssignment(randomUUID())).toEqual([]);
      await expect(app.lookups.arrivedVisitsOfAssignment('not-a-uuid')).rejects.toThrow(TypeError);
      expect(await app.lookups.assignmentContext(randomUUID())).toBeUndefined();
      expect(await app.lookups.assignmentContext('not-a-uuid')).toBeUndefined();
    });
  });

  describe('the Part B queries', () => {
    test('GetJobOffer and ListMyJobOffers show a technician only their own offers, area level only', async () => {
      const t = world.technician();
      const stranger = world.technician();
      const seeded = await world.seedOffering([t.technicianId]);
      const offer = seeded.offers[0];
      if (offer === undefined) throw new Error('offer');
      const view = await app.queries.getJobOffer(t.userId, offer.id);
      expect(view.trade_code).toBe('PLUMBING');
      expect(view.availability_windows).toHaveLength(1);
      expect(JSON.stringify(view)).not.toMatch(/property|requester|case|address/i);
      expect((await appRejection(app.queries.getJobOffer(stranger.userId, offer.id))).code).toBe(
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
      );
      expect((await appRejection(app.queries.getJobOffer(t.userId, randomUUID()))).code).toBe(
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
      );
      expect((await app.queries.listMyJobOffers(t.userId, EVERY_ROW)).map((o) => o.id)).toContain(
        offer.id,
      );
      expect(await app.queries.listMyJobOffers(stranger.userId, EVERY_ROW)).toEqual([]);
    });

    test('GetAssignment, GetAppointment and ListMyAppointments answer the assigned technician; the ETA says there is no source', async () => {
      const t = world.technician();
      const stranger = world.technician();
      const assigned = await world.seedAssigned(t.technicianId);
      const appointment = (await schedule(t.userId, assigned.requestId)).data.appointment;
      const assignment = await app.queries.getAssignment(t.userId, assigned.requestId);
      expect(assignment.service_request_id).toBe(assigned.requestId);
      expect(
        (await appRejection(app.queries.getAssignment(stranger.userId, assigned.requestId))).code,
      ).toBe('FULFILLMENT_ACTOR_NOT_PERMITTED');
      expect(
        (await app.queries.getTechnicianAppointment(t.userId, appointment.id, new Set())).state,
      ).toBe('CONFIRMED');
      expect(
        (await app.queries.getAppointment(appointment.id, householdViewer(randomUUID()))).id,
      ).toBe(appointment.id);
      expect(
        (
          await appRejection(
            app.queries.getTechnicianAppointment(stranger.userId, appointment.id, new Set()),
          )
        ).code,
      ).toBe('FULFILLMENT_ACTOR_NOT_PERMITTED');
      expect(
        (await app.queries.listMyAppointments(t.userId, EVERY_ROW)).map((a) => a.id),
      ).toContain(appointment.id);
      expect(await app.queries.listMyAppointments(stranger.userId, EVERY_ROW)).toEqual([]);
      expect(await app.queries.getTechnicianEta(assigned.requestId)).toEqual({
        service_request_id: assigned.requestId,
        available: false,
        reason: 'NO_ETA_SOURCE',
      });
      expect((await appRejection(app.queries.getTechnicianEta(randomUUID()))).code).toBe(
        'FULFILLMENT_SERVICE_REQUEST_NOT_FOUND',
      );
    });
  });

  describe('identity per resource (fix round: M1, M2) and the schedule eligibility re-check', () => {
    test('M1: a staff member holding technician rows at two companies is refused when assigning ANY of their own rows; nothing is written', async () => {
      const admin = world.technician();
      const secondRow = world.addRow(admin.userId);
      const other = world.technician();
      const seeded = await world.seedOffering([other.technicianId]);
      await inTx((tx) =>
        app.commands.escalateManualDispatch(tx, {
          actor: SYSTEM_MATCHING(),
          operationId: randomUUID(),
          requestId: seeded.requestId,
          reasonCode: 'NO_ELIGIBLE_TECHNICIAN',
        }),
      );
      const assign = (technicianId: string) =>
        inTx((tx) =>
          app.commands.assignTechnician(tx, {
            actor: user(admin.userId),
            operationId: randomUUID(),
            requestId: seeded.requestId,
            assigneeTechnicianId: technicianId,
          }),
        );
      const before = await countRows(
        'SELECT count(*) AS n FROM fulfillment.match_candidates WHERE service_request_id = $1',
        [seeded.requestId],
      );
      for (const row of [admin.technicianId, secondRow]) {
        expect((await appRejection(assign(row))).code).toBe('FULFILLMENT_ACTOR_NOT_PERMITTED');
      }
      expect(
        await countRows(
          'SELECT count(*) AS n FROM fulfillment.match_candidates WHERE service_request_id = $1',
          [seeded.requestId],
        ),
      ).toBe(before);
      expect((await world.loadRequest(seeded.requestId)).state).toBe('MANUAL_DISPATCH');
      // another person's row is assignable by the same staff member
      expect((await assign(other.technicianId)).data.request.state).toBe('ASSIGNED');
    });

    test('M1: an unreadable identity source fails the self-dispatch guard closed', async () => {
      const t = world.technician();
      const seeded = await world.seedOffering([t.technicianId]);
      await inTx((tx) =>
        app.commands.escalateManualDispatch(tx, {
          actor: SYSTEM_MATCHING(),
          operationId: randomUUID(),
          requestId: seeded.requestId,
          reasonCode: 'NO_ELIGIBLE_TECHNICIAN',
        }),
      );
      world.hooks.identity = () => Promise.reject(new Error('down'));
      // the hook guards techniciansOfUser only; the assignee lookup is the one under test
      world.hooks.owner = () => Promise.reject(new Error('down'));
      try {
        const error = await appRejection(
          inTx((tx) =>
            app.commands.assignTechnician(tx, {
              actor: user(randomUUID()),
              operationId: randomUUID(),
              requestId: seeded.requestId,
              assigneeTechnicianId: t.technicianId,
            }),
          ),
        );
        expect(error.code).toBe('FULFILLMENT_PORT_UNAVAILABLE');
      } finally {
        world.hooks.identity = undefined;
        world.hooks.owner = undefined;
      }
      expect((await world.loadRequest(seeded.requestId)).state).toBe('MANUAL_DISPATCH');
    });

    test('G-FUL-002-2: who asked for the job, or lives at its home, does not send it to manual dispatch; the matching job does', async () => {
      const t = world.technician();
      const seeded = await world.seedOffering([t.technicianId]);
      const { propertyId, requesterUserId } = await world.loadRequest(seeded.requestId);
      const neighbour = randomUUID();
      world.parties.homesOf.set(neighbour, [propertyId]);
      const escalate = (actor: unknown) =>
        inTx((tx) =>
          app.commands.escalateManualDispatch(tx, {
            actor,
            operationId: randomUUID(),
            requestId: seeded.requestId,
            reasonCode: 'NO_ELIGIBLE_TECHNICIAN',
          }),
        );
      for (const tied of [requesterUserId, neighbour]) {
        expect((await appRejection(escalate(user(tied)))).code).toBe(
          'FULFILLMENT_ACTOR_NOT_PERMITTED',
        );
      }
      world.parties.down.add('propertyIdsOfUser');
      try {
        expect((await appRejection(escalate(user(randomUUID())))).code).toBe(
          'FULFILLMENT_PORT_UNAVAILABLE',
        );
        expect((await world.loadRequest(seeded.requestId)).state).toBe('OFFERING');
        await escalate(SYSTEM_MATCHING());
      } finally {
        world.parties.down.clear();
      }
      expect((await world.loadRequest(seeded.requestId)).state).toBe('MANUAL_DISPATCH');
    });

    test.each([
      'technician',
      'organizationIdsOfUser',
      'isTechnicianOfContractor',
      'propertyIdsOfUser',
    ] as const)(
      'G-FUL-002-2: whether the staff member is independent cannot be read (%s): refused as retryable, and nothing is written',
      async (fact) => {
        const t = world.technician();
        const seeded = await world.seedOffering([t.technicianId]);
        await inTx((tx) =>
          app.commands.escalateManualDispatch(tx, {
            actor: SYSTEM_MATCHING(),
            operationId: randomUUID(),
            requestId: seeded.requestId,
            reasonCode: 'NO_ELIGIBLE_TECHNICIAN',
          }),
        );
        const staff = randomUUID();
        const assign = () =>
          inTx((tx) =>
            app.commands.assignTechnician(tx, {
              actor: user(staff),
              operationId: randomUUID(),
              requestId: seeded.requestId,
              assigneeTechnicianId: t.technicianId,
            }),
          );
        world.parties.down.add(fact);
        try {
          expect((await appRejection(assign())).code).toBe('FULFILLMENT_PORT_UNAVAILABLE');
        } finally {
          world.parties.down.clear();
        }
        expect((await world.loadRequest(seeded.requestId)).state).toBe('MANUAL_DISPATCH');
        expect((await assign()).data.request.state).toBe('ASSIGNED');
      },
    );

    test('G-FUL-002-3: nobody behind the assignment has a tie to the job or the technician; nothing is written', async () => {
      const t = world.technician();
      const seeded = await world.seedOffering([t.technicianId]);
      await inTx((tx) =>
        app.commands.escalateManualDispatch(tx, {
          actor: SYSTEM_MATCHING(),
          operationId: randomUUID(),
          requestId: seeded.requestId,
          reasonCode: 'NO_ELIGIBLE_TECHNICIAN',
        }),
      );
      const { propertyId, requesterUserId } = await world.loadRequest(seeded.requestId);
      const [staff, member, neighbour] = [randomUUID(), randomUUID(), randomUUID()];
      world.parties.companiesOf.set(member, [world.companyOf(t.technicianId)]);
      world.parties.homesOf.set(neighbour, [propertyId]);
      const assign = (actor: string, alsoDecidedBy: readonly string[] = []) =>
        inTx((tx) =>
          app.commands.assignTechnician(tx, {
            actor: user(actor),
            operationId: randomUUID(),
            requestId: seeded.requestId,
            assigneeTechnicianId: t.technicianId,
            alsoDecidedBy,
          }),
        );
      for (const tied of [t.userId, member, neighbour, requesterUserId]) {
        for (const [actor, others] of [
          [tied, []],
          [staff, [randomUUID(), tied]],
        ] as const) {
          expect((await appRejection(assign(actor, others))).code).toBe(
            'FULFILLMENT_ACTOR_NOT_PERMITTED',
          );
        }
      }
      expect((await world.loadRequest(seeded.requestId)).state).toBe('MANUAL_DISPATCH');
      expect((await assign(staff, [randomUUID()])).data.request.state).toBe('ASSIGNED');
    });

    test('a technician at two companies can answer both companies offers; another user cannot answer either', async () => {
      const t = world.technician();
      const second = world.addRow(t.userId);
      const stranger = world.technician();
      const seeded = await world.seedOffering([second]);
      const offer = seeded.offers[0];
      if (offer === undefined) throw new Error('offer');
      expect((await appRejection(accept(stranger.userId, offer.id))).code).toBe(
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
      );
      const done = await accept(t.userId, offer.id);
      expect(done.data.offer.state).toBe('ACCEPTED');
      // the assignment is the SECOND row's: en route is answered by that same user
      const scheduled = await schedule(t.userId, seeded.requestId);
      expect(scheduled.data.appointment.state).toBe('CONFIRMED');
    });

    test('G-FUL-007-1: before the day of the visit, in the zone of its area, "on the way" is not offered and is refused, and nothing is written', async () => {
      const zones = {
        chicago: { serviceRegionId: CHICAGO_REGION },
        // no area, and a source that is down: only what is certain in every zone is refused
        none: {},
      };
      const down = world.build({
        regionTimeZones: { timeZonesOf: () => Promise.reject(new Error('zones down')) },
      }).app;
      for (const [name, instance, options, lastRefused, firstAccepted] of [
        // the visit starts 2026-11-12T10:00Z, 4 in the morning in Chicago
        ['chicago', app, zones.chicago, '2026-11-12T05:59:59Z', '2026-11-12T06:00:00Z'],
        ['none', app, zones.none, '2026-11-11T09:00:00Z', '2026-11-11T09:00:01Z'],
        ['down', down, zones.chicago, '2026-11-11T09:00:00Z', '2026-11-11T09:00:01Z'],
      ] as const) {
        const t = world.technician();
        const seeded = await world.seedAssigned(t.technicianId, options);
        const { id } = (await schedule(t.userId, seeded.requestId)).data.appointment;
        const setOut = () =>
          inTx((tx) =>
            instance.commands.markTechnicianEnRoute(tx, {
              actor: user(t.userId),
              operationId: randomUUID(),
              appointmentId: id,
            }),
          );
        const words = async () =>
          (
            await instance.queries.getTechnicianAppointment(
              t.userId,
              id,
              new Set(['MARK_EN_ROUTE']),
            )
          ).allowed_actions;
        try {
          for (const early of ['2026-11-10T12:00:00Z', lastRefused]) {
            world.setNow(at(early));
            const { version } = await world.loadRequest(seeded.requestId);
            const refused = await appRejection(setOut());
            expect([refused.code, refused.details], `${name} ${early}`).toEqual([
              'FULFILLMENT_PRECONDITION_NOT_MET',
              { precondition: 'VISIT_DAY_NOT_REACHED' },
            ]);
            expect(await words(), `${name} ${early}`).not.toContain('MARK_EN_ROUTE');
            expect((await world.loadRequest(seeded.requestId)).version).toBe(version);
          }
          world.setNow(at(firstAccepted));
          expect(await words(), name).toContain('MARK_EN_ROUTE');
          expect((await setOut()).data.appointment.state, name).toBe('EN_ROUTE');
        } finally {
          world.resetClock();
        }
      }
    });

    test('scheduling a NEW visit re-checks eligibility: an ineligible, stale or unknown finding refuses and writes nothing', async () => {
      const t = world.technician();
      const assigned = await world.seedAssigned(t.technicianId);
      world.findingOverride.set(t.technicianId, (request) => ({
        technicianId: t.technicianId,
        serviceRequestId: request.serviceRequestId,
        outcome: 'INELIGIBLE',
        blocks: ['CREDENTIAL'],
        evaluatedAt: NOW,
      }));
      expect((await appRejection(schedule(t.userId, assigned.requestId))).code).toBe(
        'FULFILLMENT_NOT_ELIGIBLE',
      );
      world.findingOverride.set(t.technicianId, (request) => ({
        technicianId: t.technicianId,
        serviceRequestId: request.serviceRequestId,
        outcome: 'ELIGIBLE',
        blocks: [],
        evaluatedAt: new Date(
          NOW.getTime() -
            (FIXTURE['fulfillment.eligibility-freshness'].eligibilityFindingMaxAgeSeconds + 1) *
              1000,
        ),
      }));
      expect((await appRejection(schedule(t.userId, assigned.requestId))).code).toBe(
        'FULFILLMENT_ELIGIBILITY_STALE',
      );
      world.findingOverride.set(t.technicianId, () => new Error('down'));
      expect((await appRejection(schedule(t.userId, assigned.requestId))).code).toBe(
        'FULFILLMENT_ELIGIBILITY_UNDETERMINED',
      );
      world.findingOverride.delete(t.technicianId);
      expect(
        await countRows(
          'SELECT count(*) AS n FROM fulfillment.appointments WHERE service_request_id = $1',
          [assigned.requestId],
        ),
      ).toBe(0);
      // operational moves on an existing visit are not eligibility-gated: the technician is suspended mid-job
      expect((await schedule(t.userId, assigned.requestId)).data.appointment.state).toBe(
        'CONFIRMED',
      );
      world.findingOverride.set(t.technicianId, (request) => ({
        technicianId: t.technicianId,
        serviceRequestId: request.serviceRequestId,
        outcome: 'INELIGIBLE',
        blocks: ['POLICY'],
        evaluatedAt: NOW,
      }));
      const appointment = (await app.queries.listMyAppointments(t.userId, EVERY_ROW))[0];
      if (appointment === undefined) throw new Error('appointment');
      await world.visitDayHasCome(appointment.id);
      const en = await inTx((tx) =>
        app.commands.markTechnicianEnRoute(tx, {
          actor: user(t.userId),
          operationId: randomUUID(),
          appointmentId: appointment.id,
        }),
      );
      expect(en.data.appointment.state).toBe('EN_ROUTE');
      world.findingOverride.delete(t.technicianId);
    });

    test('GetAssignment answers an unknown request and a known but unassigned one identically (ruling 13)', async () => {
      const t = world.technician();
      const offering = await world.seedOffering([t.technicianId]);
      const unknown = await appRejection(app.queries.getAssignment(t.userId, randomUUID()));
      const unassigned = await appRejection(
        app.queries.getAssignment(t.userId, offering.requestId),
      );
      expect([unknown.code, unassigned.code]).toEqual([
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
        'FULFILLMENT_ACTOR_NOT_PERMITTED',
      ]);
    });

    test('ListMyJobOffers leaves out an expired offer that was never closed', async () => {
      const t = world.technician();
      const seeded = await world.seedOffering([t.technicianId]);
      const offer = seeded.offers[0];
      if (offer === undefined) throw new Error('offer');
      expect((await app.queries.listMyJobOffers(t.userId, EVERY_ROW)).map((o) => o.id)).toContain(
        offer.id,
      );
      world.setNow(new Date(NOW.getTime() + 7_200_001));
      try {
        const later = world.build().app;
        expect(
          (await later.queries.listMyJobOffers(t.userId, EVERY_ROW)).map((o) => o.id),
        ).not.toContain(offer.id);
      } finally {
        world.resetClock();
      }
    });
  });
});
