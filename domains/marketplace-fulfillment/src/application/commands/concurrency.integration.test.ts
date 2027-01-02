import { randomUUID } from 'node:crypto';

import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { assignmentRepository } from '../../infrastructure/repositories/assignment-repository.js';
import { appointmentRepository } from '../../infrastructure/repositories/appointment-repository.js';
import { useTestDatabase } from '../../infrastructure/repositories/fulfillment.test-support.js';
import { matchCandidateRepository } from '../../infrastructure/repositories/match-candidate-repository.js';
import { serviceRequestRepository } from '../../infrastructure/repositories/service-request-repository.js';
import { NO_WORK, EVERY_ROW, at } from './application.test-support.js';
import { SYSTEM_EXPIRY, SYSTEM_MATCHING, createWorld } from './part-b.test-support.js';

/**
 * THE CONCURRENCY BATTERY of FIX-FUL-002 Part B (plan section 14, T-C1 to T-C11), over real
 * PostgreSQL through the production commands. A loser is asserted to meet ONE OF the legitimate
 * refusals of its timing (never a bare success, never another code), and the final state is asserted
 * to be consistent whichever command won. "Both reads before either write" is forced by holding the
 * request row from a third connection: every command does its reads, then blocks on its first write
 * until the row is released, so the loser's claim must refuse. Rounds repeat so both write orders occur.
 *
 * Lock order under test (plan 5.2): request row, technician calendar, offers (ascending id),
 * admissions, assignments, appointments.
 */
const LOSER_CODES = [
  'VERSION_CONFLICT',
  'FULFILLMENT_INVALID_STATE_TRANSITION',
  'FULFILLMENT_OFFER_ALREADY_ACCEPTED',
];
const ROUNDS = 5;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('FIX-FUL-002 Part B: the concurrency battery', { timeout: 120_000 }, () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = createWorld({ db, bare });
  const { inTx, user } = world;
  let app = undefined as unknown as ReturnType<typeof world.build>['app'];
  beforeAll(() => {
    app = world.build().app;
  });

  const codeOf = (result: PromiseSettledResult<unknown>): string =>
    result.status === 'rejected' && isAppError(result.reason)
      ? result.reason.code
      : 'NOT_AN_APP_ERROR';
  const fulfilled = (results: PromiseSettledResult<unknown>[]) =>
    results.filter((r) => r.status === 'fulfilled');
  const accept = (userId: string, offerId: string, instance = app) =>
    inTx((tx) =>
      instance.commands.acceptJobOffer(tx, {
        actor: user(userId),
        operationId: randomUUID(),
        offerId,
      }),
    );

  /** Holds a request row from a third connection until `release`; resolves when it is held. */
  async function holdRow(requestId: string): Promise<() => Promise<void>> {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked = (): void => undefined;
    const gotLock = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const holder = db().transaction(async (tx) => {
      await tx.query('SELECT 1 FROM fulfillment.service_requests WHERE id = $1 FOR UPDATE', [
        requestId,
      ]);
      locked();
      await held;
    });
    await gotLock;
    return async () => {
      release();
      await holder;
    };
  }

  /** Waits until `count` backends are blocked on a lock (their reads are done), or a short timeout. */
  async function waitBlocked(count: number): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const { rows } = await db().transaction((tx) =>
        tx.query<{ n: string }>(
          "SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        ),
      );
      if (Number(rows[0]?.n) >= count) return;
      await sleep(20);
    }
  }

  /** Runs the tasks together, each past its reads and held at its first write, then releases them. */
  async function bothReadFirst(
    requestId: string,
    tasks: readonly (() => Promise<unknown>)[],
    /** How many of the tasks reach a first write (a task that refuses on its reads never blocks). */
    blocking: number = tasks.length,
  ): Promise<PromiseSettledResult<unknown>[]> {
    const release = await holdRow(requestId);
    // settled at once, so a command that refuses on its reads is never an unhandled rejection
    const running = Promise.allSettled(tasks.map((task) => task()));
    await waitBlocked(blocking);
    await release();
    return running;
  }

  const states = async (requestId: string) => {
    const offers = await world.offersOf(requestId);
    const request = await world.loadRequest(requestId);
    const assignment = await inTx((tx) => assignmentRepository.loadActiveAssignment(tx, requestId));
    const admissions = await inTx((tx) => matchCandidateRepository.listCandidates(tx, requestId));
    return { offers, request, assignment, admissions };
  };

  /** The invariants every round must leave, whichever command won. */
  const consistent = (s: Awaited<ReturnType<typeof states>>): void => {
    const accepted = s.offers.filter((o) => o.state === 'ACCEPTED');
    const open = s.offers.filter((o) => o.state === 'CREATED' || o.state === 'OFFERED');
    expect(accepted.length).toBeLessThanOrEqual(1);
    // never an open offer beside an accepted one
    if (accepted.length === 1) expect(open).toHaveLength(0);
    if (s.assignment !== undefined) {
      // an offer assignment rests on its one accepted offer; a manual dispatch rests on none
      if (s.assignment.jobOfferId === null) expect(accepted).toHaveLength(0);
      else {
        expect(accepted).toHaveLength(1);
        expect(s.assignment.jobOfferId).toBe(accepted[0]?.id);
      }
      // never an active assignment on a withdrawn admission
      const admission = s.admissions.find((a) => a.id === s.assignment?.matchCandidateId);
      expect(admission?.withdrawnAt).toBeNull();
      expect(['ASSIGNED', 'SCHEDULED']).toContain(s.request.state);
    }
  };

  test('T-C1: two technicians accept the same request at once (5 rounds): one assignment, one ACCEPTED, the other WITHDRAWN; the loser is one of three refusals', async () => {
    const observed = new Set<string>();
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = world.technician();
      const b = world.technician();
      const seeded = await world.seedOffering([a.technicianId, b.technicianId]);
      const [offerA, offerB] = seeded.offers;
      if (offerA === undefined || offerB === undefined) throw new Error('offers');
      // natural race in odd rounds; both-reads-first in even ones
      const tasks = [() => accept(a.userId, offerA.id), () => accept(b.userId, offerB.id)];
      const results =
        round % 2 === 0
          ? await bothReadFirst(seeded.requestId, tasks)
          : await Promise.allSettled(tasks.map((task) => task()));
      expect(fulfilled(results), `round ${String(round)}`).toHaveLength(1);
      const loser = results.find((r) => r.status === 'rejected');
      expect(LOSER_CODES).toContain(codeOf(loser as PromiseSettledResult<unknown>));
      observed.add(codeOf(loser as PromiseSettledResult<unknown>));
      const s = await states(seeded.requestId);
      expect(s.offers.map((o) => o.state).sort()).toEqual(['ACCEPTED', 'WITHDRAWN']);
      expect(s.request.state).toBe('ASSIGNED');
      consistent(s);
    }
    // the forced rounds all meet the claim's compare-and-set
    expect(observed.has('VERSION_CONFLICT')).toBe(true);
  });

  test('T-C2: one technician accepts twice, sequentially and at once: one assignment; a sequential retry is the prior result', async () => {
    const t = world.technician();
    const sequential = await world.seedOffering([t.technicianId]);
    const first = sequential.offers[0];
    if (first === undefined) throw new Error('offer');
    const one = await accept(t.userId, first.id);
    const two = await accept(t.userId, first.id);
    expect(two.outcome).toBe('unchanged');
    expect(two.data.assignment.id).toBe(one.data.assignment.id);

    for (let round = 0; round < ROUNDS; round += 1) {
      const u = world.technician();
      const seeded = await world.seedOffering([u.technicianId]);
      const offer = seeded.offers[0];
      if (offer === undefined) throw new Error('offer');
      const tasks = [() => accept(u.userId, offer.id), () => accept(u.userId, offer.id)];
      const results =
        round % 2 === 0
          ? await bothReadFirst(seeded.requestId, tasks)
          : await Promise.allSettled(tasks.map((task) => task()));
      const changed = results.filter(
        (r) => r.status === 'fulfilled' && (r.value as { outcome: string }).outcome === 'changed',
      );
      expect(changed).toHaveLength(1);
      for (const loser of results.filter((r) => r.status === 'rejected')) {
        expect(LOSER_CODES).toContain(codeOf(loser));
      }
      const s = await states(seeded.requestId);
      expect(s.offers.map((o) => o.state)).toEqual(['ACCEPTED']);
      expect(
        (
          await inTx((tx) =>
            tx.query('SELECT 1 FROM fulfillment.assignments WHERE service_request_id = $1', [
              seeded.requestId,
            ]),
          )
        ).rows,
      ).toHaveLength(1);
      consistent(s);
    }
  });

  test('T-C3: two OfferJobs race on a serial request (5 rounds): never two open offers; the loser meets the claim', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = world.technician();
      const b = world.technician();
      const seeded = await world.seedOffering([a.technicianId, b.technicianId], { offers: false });
      const offer = () =>
        inTx((tx) =>
          app.commands.offerJob(tx, {
            actor: SYSTEM_MATCHING(),
            operationId: randomUUID(),
            requestId: seeded.requestId,
          }),
        );
      const results = await bothReadFirst(seeded.requestId, [offer, offer]);
      expect(fulfilled(results), `round ${String(round)}`).toHaveLength(1);
      const loser = results.find((r) => r.status === 'rejected');
      expect(['VERSION_CONFLICT', 'FULFILLMENT_OPEN_OFFER_EXISTS']).toContain(
        codeOf(loser as PromiseSettledResult<unknown>),
      );
      const s = await states(seeded.requestId);
      expect(s.offers.filter((o) => o.state === 'CREATED' || o.state === 'OFFERED')).toHaveLength(
        1,
      );
      consistent(s);
    }
  });

  test('T-C4: an acceptance racing a late OfferJob never leaves an OFFERED beside an ACCEPTED; a leftover CREATED offer is withdrawn by the acceptance', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = world.technician();
      const b = world.technician();
      const seeded = await world.seedOffering([a.technicianId, b.technicianId], { offers: false });
      // a offered first (serial), b still untried when the acceptance races a second OfferJob
      await inTx((tx) =>
        app.commands.offerJob(tx, {
          actor: SYSTEM_MATCHING(),
          operationId: randomUUID(),
          requestId: seeded.requestId,
        }),
      );
      const offered = (await world.offersOf(seeded.requestId))[0];
      if (offered === undefined) throw new Error('offer');
      const owner = [a, b].find((t) => t.technicianId === offered.technicianId);
      if (owner === undefined) throw new Error('owner');
      const late = () =>
        inTx((tx) =>
          app.commands.offerJob(tx, {
            actor: SYSTEM_MATCHING(),
            operationId: randomUUID(),
            requestId: seeded.requestId,
          }),
        );
      // the late OfferJob meets the open offer on its reads and refuses; only the acceptance blocks
      const results = await bothReadFirst(
        seeded.requestId,
        [() => accept(owner.userId, offered.id), late],
        1,
      );
      expect(fulfilled(results).length).toBeLessThanOrEqual(2);
      const s = await states(seeded.requestId);
      consistent(s);
      expect(
        s.offers.filter(
          (o) => o.state === 'OFFERED' && s.offers.some((x) => x.state === 'ACCEPTED'),
        ),
      ).toHaveLength(0);
    }
    // a leftover CREATED sibling (an offer made but never sent) is withdrawn in the acceptance transaction
    const a = world.technician();
    const b = world.technician();
    const seeded = await world.seedOffering([a.technicianId, b.technicianId], { offers: false });
    const { makeOffer, createOfferThroughRules } =
      await import('../../infrastructure/repositories/rules.test-support.js');
    const cands = await inTx((tx) => matchCandidateRepository.listCandidates(tx, seeded.requestId));
    const ca = cands.find((c) => c.technicianId === a.technicianId);
    const cb = cands.find((c) => c.technicianId === b.technicianId);
    if (ca === undefined || cb === undefined) throw new Error('admissions');
    const sent = await inTx((tx) =>
      makeOffer(tx, seeded.requestId, ca.id, new Date(world.now.getTime() + 7_200_000)),
    );
    await inTx((tx) => createOfferThroughRules(tx, seeded.requestId, cb.id));
    await accept(a.userId, sent.id);
    const after = await world.offersOf(seeded.requestId);
    expect(after.map((o) => o.state).sort()).toEqual(['ACCEPTED', 'WITHDRAWN']);
  });

  test('T-C5: the loser meets a listed refusal whether its reads were all stale or the winner committed before its first read; the request is read before the siblings (pinned)', async () => {
    const seenAfterIdentity = new Set<string>();
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = world.technician();
      const b = world.technician();
      const seeded = await world.seedOffering([a.technicianId, b.technicianId]);
      const [offerA, offerB] = seeded.offers;
      if (offerA === undefined || offerB === undefined) throw new Error('offers');
      // the loser is held before its first read; the winner commits; then the loser reads fresh
      let release = (): void => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let arrived = (): void => undefined;
      const at = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      world.hooks.identity = async (userId) => {
        if (userId === b.userId) {
          arrived();
          await held;
        }
      };
      const loser = accept(b.userId, offerB.id);
      const settled = loser.then(
        () => 'accepted',
        (error: unknown) => (isAppError(error) ? error.code : 'NOT_AN_APP_ERROR'),
      );
      await at;
      await accept(a.userId, offerA.id);
      world.hooks.identity = undefined;
      release();
      const code = await settled;
      expect(LOSER_CODES, `round ${String(round)}`).toContain(code);
      seenAfterIdentity.add(code);
      consistent(await states(seeded.requestId));
    }
    // read fresh after the winner's commit, the loser's own offer is already WITHDRAWN
    expect(seenAfterIdentity.has('FULFILLMENT_INVALID_STATE_TRANSITION')).toBe(true);
  });

  test('T-C6: an acceptance racing an admission withdrawal (5 rounds, both write orders): never an assignment on a withdrawn admission', async () => {
    const outcomes = new Set<string>();
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = world.technician();
      const seeded = await world.seedOffering([a.technicianId]);
      const offer = seeded.offers[0];
      if (offer === undefined) throw new Error('offer');
      const candidate = (
        await inTx((tx) => matchCandidateRepository.listCandidates(tx, seeded.requestId))
      )[0];
      if (candidate === undefined) throw new Error('candidate');
      const withdraw = () =>
        inTx((tx) =>
          app.commands.withdrawAdmission(tx, {
            actor: SYSTEM_MATCHING(),
            operationId: randomUUID(),
            requestId: seeded.requestId,
            candidateId: candidate.id,
            reasonCode: 'ELIGIBILITY_LOST',
          }),
        );
      // after the first write of either, the other must refuse; the gate forces both reads first
      const results = await bothReadFirst(seeded.requestId, [
        () => accept(a.userId, offer.id),
        withdraw,
      ]);
      expect(fulfilled(results), `round ${String(round)}`).toHaveLength(1);
      const loser = results.find((r) => r.status === 'rejected');
      outcomes.add(codeOf(loser as PromiseSettledResult<unknown>));
      expect([...LOSER_CODES, 'FULFILLMENT_ACTIVE_ASSIGNMENT_EXISTS']).toContain(
        codeOf(loser as PromiseSettledResult<unknown>),
      );
      consistent(await states(seeded.requestId));
    }
    expect(outcomes.size).toBeGreaterThan(0);
    // sequential, both orders: the withdrawal first leaves nothing to accept; the acceptance first refuses the withdrawal
    const b = world.technician();
    const first = await world.seedOffering([b.technicianId]);
    const cand = (
      await inTx((tx) => matchCandidateRepository.listCandidates(tx, first.requestId))
    )[0];
    const offer = first.offers[0];
    if (cand === undefined || offer === undefined) throw new Error('seed');
    await inTx((tx) =>
      app.commands.withdrawAdmission(tx, {
        actor: SYSTEM_MATCHING(),
        operationId: randomUUID(),
        requestId: first.requestId,
        candidateId: cand.id,
        reasonCode: 'ELIGIBILITY_LOST',
      }),
    );
    await expect(accept(b.userId, offer.id)).rejects.toMatchObject({
      code: 'FULFILLMENT_INVALID_STATE_TRANSITION',
    });
  });

  test('T-C7: an acceptance racing a cancellation, and one racing an escalation: one outcome, a consistent final state', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = world.technician();
      const seeded = await world.seedOffering([a.technicianId]);
      const offer = seeded.offers[0];
      if (offer === undefined) throw new Error('offer');
      const cancel = () =>
        inTx((tx) =>
          app.commands.cancelServiceRequest(tx, {
            actor: user(seeded.requester),
            operationId: randomUUID(),
            requestId: seeded.requestId,
            reasonCode: 'NO_LONGER_NEEDED',
            readWork: NO_WORK,
          }),
        );
      const results = await bothReadFirst(seeded.requestId, [
        () => accept(a.userId, offer.id),
        cancel,
      ]);
      expect(fulfilled(results), `cancel round ${String(round)}`).toHaveLength(1);
      const s = await states(seeded.requestId);
      if (s.request.state === 'CANCELLED') {
        expect(s.assignment).toBeUndefined();
        expect(s.offers.every((o) => o.state === 'WITHDRAWN')).toBe(true);
      } else {
        expect(s.request.state).toBe('ASSIGNED');
      }
      consistent(s);
    }
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = world.technician();
      const seeded = await world.seedOffering([a.technicianId]);
      const offer = seeded.offers[0];
      if (offer === undefined) throw new Error('offer');
      const escalate = () =>
        inTx((tx) =>
          app.commands.escalateManualDispatch(tx, {
            actor: SYSTEM_MATCHING(),
            operationId: randomUUID(),
            requestId: seeded.requestId,
            reasonCode: 'NO_ELIGIBLE_TECHNICIAN',
          }),
        );
      const results = await bothReadFirst(seeded.requestId, [
        () => accept(a.userId, offer.id),
        escalate,
      ]);
      expect(fulfilled(results), `escalate round ${String(round)}`).toHaveLength(1);
      const s = await states(seeded.requestId);
      if (s.request.state === 'MANUAL_DISPATCH') {
        expect(s.assignment).toBeUndefined();
        expect(s.offers.every((o) => o.state === 'WITHDRAWN')).toBe(true);
      } else {
        expect(s.request.state).toBe('ASSIGNED');
      }
      consistent(s);
    }
  });

  test('T-C8a: the FUL-003 admission-first versus claim-first inversion deadlocks as raw repository calls and surfaces DATABASE_SERIALIZATION_FAILURE', async () => {
    // the inversion, forced: tx1 locks the admission then wants the request; tx2 holds the request then wants the admission
    const a = world.technician();
    const seeded = await world.seedOffering([a.technicianId]);
    const candidate = (
      await inTx((tx) => matchCandidateRepository.listCandidates(tx, seeded.requestId))
    )[0];
    if (candidate === undefined) throw new Error('candidate');
    const request = await world.loadRequest(seeded.requestId);
    // tx2 holds the request (the claim) and then wants the admission; tx1 locks the admission first
    // (withdrawCandidate) and then wants the request: each waits for the other
    const tx2 = db().transaction(async (tx: Transaction) => {
      await serviceRequestRepository.saveServiceRequest(tx, {
        id: request.id,
        state: request.state,
        version: request.version,
      });
      await sleep(600);
      await assignmentRepository.createAssignment(tx, {
        matchCandidateId: candidate.id,
        assignedAt: new Date(),
      });
    });
    await sleep(150);
    const tx1 = db().transaction(async (tx: Transaction) => {
      await matchCandidateRepository.withdrawCandidate(tx, candidate.id, new Date());
    });
    const results = await Promise.allSettled([tx1, tx2]);
    const failures = results.filter((r) => r.status === 'rejected');
    expect(failures.length).toBeGreaterThanOrEqual(1);
    expect(failures.map(codeOf)).toContain('DATABASE_SERIALIZATION_FAILURE');
  });

  test('T-C8b: the request-first withdrawal never deadlocks against an acceptance (20 rounds)', async () => {
    const codes = new Set<string>();
    for (let round = 0; round < 4 * ROUNDS; round += 1) {
      const t = world.technician();
      const s = await world.seedOffering([t.technicianId]);
      const offer = s.offers[0];
      const cand = (
        await inTx((tx) => matchCandidateRepository.listCandidates(tx, s.requestId))
      )[0];
      if (offer === undefined || cand === undefined) throw new Error('seed');
      const withdraw = () =>
        inTx((tx) =>
          app.commands.withdrawAdmission(tx, {
            actor: SYSTEM_MATCHING(),
            operationId: randomUUID(),
            requestId: s.requestId,
            candidateId: cand.id,
            reasonCode: 'ELIGIBILITY_LOST',
          }),
        );
      const tasks = [() => accept(t.userId, offer.id), withdraw];
      const outcome =
        round % 2 === 0
          ? await bothReadFirst(s.requestId, tasks)
          : await Promise.allSettled(tasks.map((task) => task()));
      for (const r of outcome) {
        const code = codeOf(r);
        codes.add(r.status === 'fulfilled' ? 'OK' : code);
        expect(code).not.toBe('DATABASE_SERIALIZATION_FAILURE');
      }
      consistent(await states(s.requestId));
    }
    expect(codes.has('OK')).toBe(true);
  });

  test('T-C9: two requests book overlapping windows for one technician at once (5 rounds): exactly one commits, the other is an overlap; a raw race without the lock is held by the constraint', async () => {
    const window = { start: at('2026-11-12T10:00:00Z'), end: at('2026-11-12T12:00:00Z') };
    for (let round = 0; round < ROUNDS; round += 1) {
      const t = world.technician();
      const one = await world.seedAssigned(t.technicianId);
      const two = await world.seedAssigned(t.technicianId);
      const book = (requestId: string) =>
        inTx((tx) =>
          app.commands.scheduleAppointment(tx, {
            actor: user(t.userId),
            operationId: randomUUID(),
            requestId,
            windowStartsAt: window.start,
            windowEndsAt: window.end,
          }),
        );
      const results = await Promise.allSettled([book(one.requestId), book(two.requestId)]);
      expect(fulfilled(results), `round ${String(round)}`).toHaveLength(1);
      expect(
        codeOf(results.find((r) => r.status === 'rejected') as PromiseSettledResult<unknown>),
      ).toBe('FULFILLMENT_APPOINTMENT_OVERLAP');
      const live = await inTx((tx) =>
        appointmentRepository.listLiveAppointmentsForTechnician(tx, t.technicianId),
      );
      expect(live).toHaveLength(1);
    }
    // no calendar lock: two raw transactions writing the same window; the exclusion constraint decides
    const t = world.technician();
    const one = await world.seedAssigned(t.technicianId);
    const two = await world.seedAssigned(t.technicianId);
    const raw = async (requestId: string) =>
      inTx(async (tx) => {
        const assignment = await assignmentRepository.loadActiveAssignment(tx, requestId);
        if (assignment === undefined) throw new Error('assignment');
        const created = await appointmentRepository.createAppointment(tx, {
          serviceRequestId: requestId,
          assignmentId: assignment.id,
        });
        await sleep(100);
        return appointmentRepository.saveAppointment(tx, {
          id: created.id,
          state: 'SCHEDULED',
          windowStartsAt: window.start,
          windowEndsAt: window.end,
          version: created.version,
        });
      });
    const rawResults = await Promise.allSettled([raw(one.requestId), raw(two.requestId)]);
    expect(fulfilled(rawResults)).toHaveLength(1);
    // Without the calendar lock each constraint check can wait on the other's in-flight row, so
    // the loser is the exclusion refusal or a deadlock casualty (the FUL-003 loser-interleaving
    // class, 6f56849; CI runs 43542919675 and 43543958448 hit the deadlock). Either way exactly
    // one appointment exists; the locked command path above stays deterministic.
    expect(['FULFILLMENT_APPOINTMENT_OVERLAP', 'DATABASE_SERIALIZATION_FAILURE']).toContain(
      codeOf(rawResults.find((r) => r.status === 'rejected') as PromiseSettledResult<unknown>),
    );
    const rawLive = await inTx((tx) =>
      appointmentRepository.listLiveAppointmentsForTechnician(tx, t.technicianId),
    );
    expect(rawLive).toHaveLength(1);
  });

  test('T-C10: two reschedules by one side at count 1 of 2 race: exactly one succeeds; the allowance is then used up', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const t = world.technician();
      const assigned = await world.seedAssigned(t.technicianId);
      const first = await inTx((tx) =>
        app.commands.scheduleAppointment(tx, {
          actor: user(t.userId),
          operationId: randomUUID(),
          requestId: assigned.requestId,
          windowStartsAt: at('2026-11-12T10:00:00Z'),
          windowEndsAt: at('2026-11-12T12:00:00Z'),
        }),
      );
      const resched = (appointmentId: string, start: string, end: string) =>
        inTx((tx) =>
          app.commands.rescheduleAppointment(tx, {
            actor: user(t.userId),
            operationId: randomUUID(),
            appointmentId,
            side: 'TECHNICIAN',
            windowStartsAt: at(start),
            windowEndsAt: at(end),
          }),
        );
      const second = await resched(
        first.data.appointment.id,
        '2026-11-12T13:00:00Z',
        '2026-11-12T15:00:00Z',
      );
      // count is now 1 of 2: two reschedules of the live appointment race
      const live = second.data.appointment.id;
      const results = await bothReadFirst(assigned.requestId, [
        () => resched(live, '2026-11-12T15:00:00Z', '2026-11-12T17:00:00Z'),
        () => resched(live, '2026-11-12T10:00:00Z', '2026-11-12T12:00:00Z'),
      ]);
      expect(fulfilled(results), `round ${String(round)}`).toHaveLength(1);
      expect([
        'VERSION_CONFLICT',
        'FULFILLMENT_INVALID_STATE_TRANSITION',
        'FULFILLMENT_RESCHEDULE_LIMIT',
      ]).toContain(
        codeOf(results.find((r) => r.status === 'rejected') as PromiseSettledResult<unknown>),
      );
      const counted = await inTx((tx) =>
        tx.query<{ n: string }>(
          "SELECT count(*) AS n FROM fulfillment.appointment_reschedules WHERE service_request_id = $1 AND side = 'TECHNICIAN'",
          [assigned.requestId],
        ),
      );
      expect(Number(counted.rows[0]?.n)).toBe(2);
      const liveNow = (
        await inTx((tx) =>
          appointmentRepository.listLiveAppointmentsForTechnician(tx, t.technicianId),
        )
      ).length;
      expect(liveNow).toBe(1);
      // the third is refused with the support referral, never silently accepted
      const latest = (
        await inTx((tx) =>
          appointmentRepository.listLiveAppointmentsForTechnician(tx, t.technicianId),
        )
      )[0];
      if (latest === undefined) throw new Error('live');
      await expect(
        resched(latest.id, '2026-11-12T09:00:00Z', '2026-11-12T11:00:00Z'),
      ).rejects.toMatchObject({
        code: 'FULFILLMENT_RESCHEDULE_LIMIT',
      });
    }
  });

  test('T-C11: an acceptance, an escalation and a manual dispatch race on one request: the dispatch never succeeds while it is OFFERING, at most one assignment results', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = world.technician();
      const b = world.technician();
      const seeded = await world.seedOffering([a.technicianId, b.technicianId]);
      const [offerA] = seeded.offers;
      if (offerA === undefined) throw new Error('offer');
      const escalate = () =>
        inTx((tx) =>
          app.commands.escalateManualDispatch(tx, {
            actor: SYSTEM_MATCHING(),
            operationId: randomUUID(),
            requestId: seeded.requestId,
            reasonCode: 'NO_ELIGIBLE_TECHNICIAN',
          }),
        );
      const dispatch = () =>
        inTx((tx) =>
          app.commands.assignTechnician(tx, {
            actor: user(randomUUID()),
            operationId: randomUUID(),
            requestId: seeded.requestId,
            assigneeTechnicianId: b.technicianId,
          }),
        );
      // all three do their reads (the request is OFFERING) and block on their first write together
      const raced = await bothReadFirst(
        seeded.requestId,
        [() => accept(a.userId, offerA.id), escalate, dispatch],
        3,
      );
      const winners = fulfilled(raced);
      expect(winners.length, `round ${String(round)}`).toBeLessThanOrEqual(1);
      // the manual dispatch read OFFERING: it can never be the winner
      expect(raced[2]?.status).toBe('rejected');
      const s = await states(seeded.requestId);
      if (s.request.state === 'MANUAL_DISPATCH') {
        // the escalation won: now (and only now) a staff dispatch assigns, exactly once
        expect(s.assignment).toBeUndefined();
        await dispatch();
        const after = await states(seeded.requestId);
        expect(after.assignment?.technicianId).toBe(b.technicianId);
        expect(after.assignment?.jobOfferId).toBeNull();
        consistent(after);
      } else {
        expect(s.assignment?.technicianId).toBe(a.technicianId);
        consistent(s);
      }
    }
  });

  test('T-C12: an acceptance racing the expiry of the same offer: one wins, the final state is consistent', async () => {
    const outcomes = new Set<string>();
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = world.technician();
      const seeded = await world.seedOffering([a.technicianId]);
      const offer = seeded.offers[0];
      const expiresAt = offer?.expiresAt;
      if (offer === undefined || expiresAt === null || expiresAt === undefined)
        throw new Error('offer');
      // each side reads the offer in a state its own clock allows: one before the expiry, one after
      const late = expiresAt;
      const expiring = world.build({ clock: () => late });
      const expire = () =>
        inTx((tx) =>
          expiring.app.commands.expireJobOffer(tx, {
            actor: SYSTEM_EXPIRY(),
            operationId: randomUUID(),
            offerId: offer.id,
          }),
        );
      const raced = await bothReadFirst(seeded.requestId, [
        () => accept(a.userId, offer.id),
        expire,
      ]);
      expect(fulfilled(raced), `round ${String(round)}`).toHaveLength(1);
      const loser = raced.find((r) => r.status === 'rejected');
      expect(LOSER_CODES).toContain(codeOf(loser as PromiseSettledResult<unknown>));
      const s = await states(seeded.requestId);
      const state = s.offers[0]?.state;
      outcomes.add(String(state));
      if (state === 'ACCEPTED') expect(s.assignment?.jobOfferId).toBe(offer.id);
      else {
        expect(state).toBe('EXPIRED');
        expect(s.assignment).toBeUndefined();
        expect(s.request.state).toBe('OFFERING');
      }
      consistent(s);
    }
    expect(outcomes.size).toBeGreaterThan(0);
  });

  test('M2: a technician at two companies accepts, schedules and lists across both rows; two-company identity is per resource', async () => {
    const t = world.technician();
    const second = world.addRow(t.userId);
    const one = await world.seedOffering([t.technicianId]);
    const two = await world.seedOffering([second]);
    const offerOne = one.offers[0];
    const offerTwo = two.offers[0];
    if (offerOne === undefined || offerTwo === undefined) throw new Error('offers');
    expect(
      (await app.queries.listMyJobOffers(t.userId, EVERY_ROW)).map((o) => o.id).sort(),
    ).toEqual([offerOne.id, offerTwo.id].sort());
    await accept(t.userId, offerOne.id);
    await accept(t.userId, offerTwo.id);
    const window = (h: number) => ({
      start: at(`2026-11-12T${String(h).padStart(2, '0')}:00:00Z`),
      end: at(`2026-11-12T${String(h + 2).padStart(2, '0')}:00:00Z`),
    });
    for (const [requestId, h] of [
      [one.requestId, 10],
      [two.requestId, 13],
    ] as const) {
      const w = window(h);
      await inTx((tx) =>
        app.commands.scheduleAppointment(tx, {
          actor: user(t.userId),
          operationId: randomUUID(),
          requestId,
          windowStartsAt: w.start,
          windowEndsAt: w.end,
        }),
      );
    }
    expect(await app.queries.listMyAppointments(t.userId, EVERY_ROW)).toHaveLength(2);
    // the other user is neither row
    const stranger = world.technician();
    expect(await app.queries.listMyAppointments(stranger.userId, EVERY_ROW)).toEqual([]);
  });

  test('T-C14 (G-FUL-002-1): the homeowner cancels the request while the technician sets out, both reads first: exactly one wins, the other meets VERSION_CONFLICT, nothing half-written', async () => {
    for (let round = 0; round < ROUNDS * 2; round += 1) {
      const t = world.technician();
      const assigned = await world.seedAssigned(t.technicianId);
      const visit = await inTx((tx) =>
        app.commands.scheduleAppointment(tx, {
          actor: user(t.userId),
          operationId: randomUUID(),
          requestId: assigned.requestId,
          windowStartsAt: at('2026-11-12T10:00:00Z'),
          windowEndsAt: at('2026-11-12T12:00:00Z'),
        }),
      );
      const cancel = () =>
        inTx((tx) =>
          app.commands.cancelServiceRequest(tx, {
            actor: user(assigned.requester),
            operationId: randomUUID(),
            requestId: assigned.requestId,
            reasonCode: 'NO_LONGER_NEEDED',
            readWork: NO_WORK,
          }),
        );
      await world.visitDayHasCome(visit.data.appointment.id);
      const enRoute = () =>
        inTx((tx) =>
          app.commands.markTechnicianEnRoute(tx, {
            actor: user(t.userId),
            operationId: randomUUID(),
            appointmentId: visit.data.appointment.id,
          }),
        );
      const results = await bothReadFirst(
        assigned.requestId,
        round % 2 === 0 ? [cancel, enRoute] : [enRoute, cancel],
      );
      expect(fulfilled(results), `round ${String(round)}`).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected').map(codeOf)).toEqual([
        'VERSION_CONFLICT',
      ]);
      const request = await world.loadRequest(assigned.requestId);
      const [appointment] = await inTx((tx) =>
        appointmentRepository.listAppointmentsForRequest(tx, assigned.requestId),
      );
      const active = (await states(assigned.requestId)).assignment;
      if (request.state === 'CANCELLED') {
        expect([appointment?.state, active]).toEqual(['CANCELLED', undefined]);
      } else {
        expect([request.state, appointment?.state]).toEqual(['SCHEDULED', 'EN_ROUTE']);
        expect(active).toBeDefined();
      }
    }
  });

  test('T-C13 (FIX-FUL-008 review m5a): a staff takeover racing the technician (en route, then a first visit time), both reads first (5 rounds each): exactly one wins, the other meets VERSION_CONFLICT, nothing half-written', async () => {
    const STAFF = randomUUID();
    const takeOver = (requestId: string, version: number) => () =>
      inTx((tx) =>
        app.commands.takeOverServiceRequest(tx, {
          actor: user(STAFF),
          operationId: randomUUID(),
          requestId,
          expectedVersion: version,
          reasonCode: 'SCHEDULE_AT_RISK',
        }),
      );
    const visits = async (requestId: string) =>
      inTx((tx) => appointmentRepository.listAppointmentsForRequest(tx, requestId));
    const ends = async (requestId: string) =>
      (
        await db().transaction((tx) =>
          tx.query<{ ended: boolean; end_reason: string | null }>(
            'SELECT ended_at IS NOT NULL AS ended, end_reason FROM fulfillment.assignments WHERE service_request_id = $1',
            [requestId],
          ),
        )
      ).rows;
    for (let round = 0; round < ROUNDS; round += 1) {
      const t = world.technician();
      const assigned = await world.seedAssigned(t.technicianId);
      const visit = await inTx((tx) =>
        app.commands.scheduleAppointment(tx, {
          actor: user(t.userId),
          operationId: randomUUID(),
          requestId: assigned.requestId,
          windowStartsAt: at('2026-11-12T10:00:00Z'),
          windowEndsAt: at('2026-11-12T12:00:00Z'),
        }),
      );
      const version = (await world.loadRequest(assigned.requestId)).version;
      await world.visitDayHasCome(visit.data.appointment.id);
      const enRoute = () =>
        inTx((tx) =>
          app.commands.markTechnicianEnRoute(tx, {
            actor: user(t.userId),
            operationId: randomUUID(),
            appointmentId: visit.data.appointment.id,
          }),
        );
      const results = await bothReadFirst(assigned.requestId, [
        takeOver(assigned.requestId, version),
        enRoute,
      ]);
      expect(fulfilled(results), `en route round ${String(round)}`).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected').map(codeOf)).toEqual([
        'VERSION_CONFLICT',
      ]);
      const request = await world.loadRequest(assigned.requestId);
      const [appointment] = await visits(assigned.requestId);
      if (request.state === 'MANUAL_DISPATCH') {
        expect(appointment?.state).toBe('CANCELLED');
        expect(await ends(assigned.requestId)).toEqual([
          { ended: true, end_reason: 'STAFF_TAKEOVER' },
        ]);
      } else {
        expect(request.state).toBe('SCHEDULED');
        expect(appointment?.state).toBe('EN_ROUTE');
        expect(await ends(assigned.requestId)).toEqual([{ ended: false, end_reason: null }]);
      }
    }
    for (let round = 0; round < ROUNDS; round += 1) {
      const t = world.technician();
      const assigned = await world.seedAssigned(t.technicianId);
      const version = (await world.loadRequest(assigned.requestId)).version;
      const schedule = () =>
        inTx((tx) =>
          app.commands.scheduleAppointment(tx, {
            actor: user(t.userId),
            operationId: randomUUID(),
            requestId: assigned.requestId,
            windowStartsAt: at('2026-11-12T10:00:00Z'),
            windowEndsAt: at('2026-11-12T12:00:00Z'),
          }),
        );
      const results = await bothReadFirst(assigned.requestId, [
        takeOver(assigned.requestId, version),
        schedule,
      ]);
      expect(fulfilled(results), `schedule round ${String(round)}`).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected').map(codeOf)).toEqual([
        'VERSION_CONFLICT',
      ]);
      const request = await world.loadRequest(assigned.requestId);
      const appointments = await visits(assigned.requestId);
      if (request.state === 'MANUAL_DISPATCH') {
        // the schedule's decision rows rolled back with it: no visit was ever made
        expect(appointments).toEqual([]);
        expect(await ends(assigned.requestId)).toEqual([
          { ended: true, end_reason: 'STAFF_TAKEOVER' },
        ]);
      } else {
        expect(request.state).toBe('SCHEDULED');
        expect(appointments.map((a) => a.state)).toEqual(['CONFIRMED']);
        expect(await ends(assigned.requestId)).toEqual([{ ended: false, end_reason: null }]);
      }
    }
  });
});
