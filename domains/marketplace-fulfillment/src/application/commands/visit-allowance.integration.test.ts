import { randomUUID } from 'node:crypto';

import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { VisitAction } from '../../domain/state-machines/visit-allowance.js';
import {
  APPOINTMENT_STATES,
  type AppointmentState,
} from '../../domain/value-objects/vocabulary.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/fulfillment.test-support.js';
import { CANCEL_REASONS_PROVISIONAL } from './request-commands.js';
import { ALL, EVERY_ROW, at, householdViewer } from './application.test-support.js';
import { SYSTEM_MATCHING, createWorld } from './part-b.test-support.js';

/**
 * FIX-FUL-007 against a real PostgreSQL (plan section 5, AC-1, AC-3, AC-4): the words a viewer is
 * given are compared with what the REAL commands then do, on fresh identical fixtures, for every
 * appointment state, a live and an ended assignment, an open and a closed request, and both sides.
 * The policy is the real scheduling definition over fixture values (OD-W4-04's shape: 120 minutes,
 * 1 to 14 days, two per side).
 */
const A_START = at('2026-11-12T10:00:00Z');
const A_END = at('2026-11-12T12:00:00Z');
const B_START = at('2026-11-12T13:00:00Z');
const B_END = at('2026-11-12T15:00:00Z');
const ALL_WORDS: ReadonlySet<VisitAction> = new Set([
  'RESCHEDULE',
  'CANCEL',
  'MARK_EN_ROUTE',
  'MARK_ARRIVED',
]);

describe('FIX-FUL-007: the visit allowance equals what the commands accept', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = createWorld({ db, bare });
  const { inTx, user } = world;
  let built = undefined as unknown as ReturnType<typeof world.build>;
  const app = () => built.app;
  beforeAll(() => {
    built = world.build();
  });

  const sql = async (text: string, params: unknown[] = []) =>
    db().transaction((tx) => tx.query(text, params as never[]));

  interface Visit {
    readonly requestId: string;
    readonly requester: string;
    readonly userId: string;
    readonly technicianId: string;
    readonly appointmentId: string;
  }

  /** A request assigned through the offer and scheduled through the command (CONFIRMED in window A). */
  async function scheduledVisit(instance = app()): Promise<Visit> {
    const t = world.technician();
    const assigned = await world.seedAssigned(t.technicianId);
    const scheduled = await inTx((tx) =>
      instance.commands.scheduleAppointment(tx, {
        actor: user(t.userId),
        operationId: randomUUID(),
        requestId: assigned.requestId,
        windowStartsAt: A_START,
        windowEndsAt: A_END,
      }),
    );
    await world.visitDayHasCome(scheduled.data.appointment.id);
    return {
      requestId: assigned.requestId,
      requester: assigned.requester,
      userId: t.userId,
      technicianId: t.technicianId,
      appointmentId: scheduled.data.appointment.id,
    };
  }

  /** Puts the fixture in a state no command path reaches on its own (states are data here, not rules). */
  async function force(
    visit: Visit,
    state: AppointmentState,
    options: { readonly ended: boolean; readonly closed: 'CANCELLED' | 'UNFULFILLED' | null },
  ): Promise<void> {
    await sql(
      `UPDATE fulfillment.appointments
          SET state = $2,
              en_route_at = CASE WHEN $2 IN ('EN_ROUTE', 'ARRIVED') THEN now() END,
              arrived_at = CASE WHEN $2 = 'ARRIVED' THEN now() END,
              cancelled_at = CASE WHEN $2 = 'CANCELLED' THEN now() END
        WHERE id = $1`,
      [visit.appointmentId, state],
    );
    if (options.ended) {
      await sql(
        `UPDATE fulfillment.assignments
            SET ended_at = assigned_at + interval '1 minute', end_reason = 'REQUEST_CANCELLED'
          WHERE service_request_id = $1`,
        [visit.requestId],
      );
    }
    if (options.closed !== null) {
      await sql('UPDATE fulfillment.service_requests SET state = $2 WHERE id = $1', [
        visit.requestId,
        options.closed,
      ]);
    }
  }

  /** Runs the command of one action as its side would; `true` when it is accepted. */
  async function accepted(visit: Visit, side: 'HOMEOWNER' | 'TECHNICIAN', action: VisitAction) {
    const actor = user(side === 'HOMEOWNER' ? visit.requester : visit.userId);
    const base = { actor, operationId: randomUUID(), appointmentId: visit.appointmentId };
    const run = () =>
      inTx((tx) => {
        switch (action) {
          case 'RESCHEDULE':
            return app().commands.rescheduleAppointment(tx, {
              ...base,
              side,
              windowStartsAt: B_START,
              windowEndsAt: B_END,
            });
          case 'CANCEL':
            return app().commands.cancelAppointment(tx, { ...base, side, reasonCode: 'OTHER' });
          case 'MARK_EN_ROUTE':
            return app().commands.markTechnicianEnRoute(tx, base);
          case 'MARK_ARRIVED':
            return app().commands.markTechnicianArrived(tx, base);
        }
      });
    try {
      await run();
      return true;
    } catch (error) {
      // a refusal is a stable code; anything else is a broken fixture, not an answer
      if ((error as { code?: unknown }).code === undefined) throw error;
      return false;
    }
  }

  for (const state of APPOINTMENT_STATES) {
    for (const ended of [false, true]) {
      // review m6: the two closed request states, CANCELLED and UNFULFILLED
      for (const closed of [null, 'CANCELLED', 'UNFULFILLED'] as const) {
        const label = `${state}, assignment ${ended ? 'ended' : 'live'}, request ${closed ?? 'open'}`;

        test(`technician: ${label}`, async () => {
          const seeded = await scheduledVisit();
          await force(seeded, state, { ended, closed });
          if (ended) {
            // the displaced technician reads nothing: the single read refuses and the list omits it
            expect(
              (
                await appRejection(
                  app().queries.getTechnicianAppointment(
                    seeded.userId,
                    seeded.appointmentId,
                    ALL_WORDS,
                  ),
                )
              ).code,
            ).toBe('FULFILLMENT_ACTOR_NOT_PERMITTED');
            expect(
              (await app().queries.listMyAppointments(seeded.userId, EVERY_ROW)).map((a) => a.id),
            ).not.toContain(seeded.appointmentId);
            // review m6: the commands are still compared. FIX-FUL-008 closed hand-off H-7: every move,
            // CANCEL included, now refuses the displaced technician (the technician side of `locate`
            // checks the assignment is live), so the words and the commands agree
            const outcomes: string[] = [];
            for (const action of ALL_WORDS) {
              const fresh = await scheduledVisit();
              await force(fresh, state, { ended, closed });
              if (await accepted(fresh, 'TECHNICIAN', action)) outcomes.push(action);
            }
            expect(outcomes).toEqual([]);
            return;
          }
          const read = await app().queries.getTechnicianAppointment(
            seeded.userId,
            seeded.appointmentId,
            ALL_WORDS,
          );
          const listed = (await app().queries.listMyAppointments(seeded.userId, EVERY_ROW)).find(
            (a) => a.id === seeded.appointmentId,
          );
          // the list carries the single read's words except RESCHEDULE (review M3: the single read is its authority)
          expect(listed?.allowed_actions ?? []).toEqual(
            read.allowed_actions.filter((word) => word !== 'RESCHEDULE'),
          );
          const mismatches: string[] = [];
          for (const action of ALL_WORDS) {
            const fresh = await scheduledVisit();
            await force(fresh, state, { ended, closed });
            const accept = await accepted(fresh, 'TECHNICIAN', action);
            if (read.allowed_actions.includes(action) !== accept) {
              mismatches.push(`${action}: listed ${String(!accept)}, command ${String(accept)}`);
            }
          }
          expect(mismatches).toEqual([]);
        });

        test(`homeowner: ${label}`, async () => {
          const seeded = await scheduledVisit();
          await force(seeded, state, { ended, closed });
          const read = await app().queries.getAppointment(
            seeded.appointmentId,
            householdViewer(seeded.requester),
          );
          const cancelListed = read.allowed_actions.cancel.reason_codes.length > 0;
          if (cancelListed) {
            expect(read.allowed_actions.cancel.reason_codes).toEqual([
              ...CANCEL_REASONS_PROVISIONAL,
            ]);
          }
          // OD-FUL-007-01: no replacement window is offered, whatever the command would accept
          expect(read.allowed_actions.reschedule.windows).toEqual([]);
          const fresh = await scheduledVisit();
          await force(fresh, state, { ended, closed });
          expect(await accepted(fresh, 'HOMEOWNER', 'CANCEL')).toBe(cancelListed);
        });
      }
    }
  }

  test('the reschedule allowance follows the side count of the active version: two per side, then gone and refused', async () => {
    const visit = await scheduledVisit();
    const words = async () =>
      (await app().queries.getTechnicianAppointment(visit.userId, visit.appointmentId, ALL_WORDS))
        .allowed_actions;
    const reschedule = async (start: Date, end: Date) => {
      const done = await inTx((tx) =>
        app().commands.rescheduleAppointment(tx, {
          actor: user(visit.userId),
          operationId: randomUUID(),
          appointmentId: visit.appointmentId,
          side: 'TECHNICIAN',
          windowStartsAt: start,
          windowEndsAt: end,
        }),
      );
      // follow the replacement: the request names it as current
      const request = await app().queries.getServiceRequest(visit.requestId);
      expect(request.current_appointment_id).toBe(done.data.appointment.id);
      (visit as { appointmentId: string }).appointmentId = done.data.appointment.id;
    };
    expect(await words()).toContain('RESCHEDULE');
    await reschedule(B_START, B_END);
    expect(await words()).toContain('RESCHEDULE');
    await reschedule(A_START, A_END);
    expect(await words()).not.toContain('RESCHEDULE');
    expect(await words()).toContain('CANCEL');
    const refused = await appRejection(
      inTx((tx) =>
        app().commands.rescheduleAppointment(tx, {
          actor: user(visit.userId),
          operationId: randomUUID(),
          appointmentId: visit.appointmentId,
          side: 'TECHNICIAN',
          windowStartsAt: B_START,
          windowEndsAt: B_END,
        }),
      ),
    );
    expect(refused.code).toBe('FULFILLMENT_RESCHEDULE_LIMIT');
  });

  test('no active scheduling version, an unreadable version, a port with no preview: RESCHEDULE is not offered (the reason is not told) and the other words stay', async () => {
    const visit = await scheduledVisit();
    const noVersion = world.build({
      active: Object.fromEntries(
        Object.entries(ALL).filter(([name]) => name !== 'fulfillment.scheduling'),
      ),
    });
    const cases = [
      noVersion,
      world.build({ policyOptions: { valuesFail: true } }),
      world.build({ policyOptions: { noPreview: true } }),
    ];
    for (const { app: instance } of cases) {
      const read = await instance.queries.getTechnicianAppointment(
        visit.userId,
        visit.appointmentId,
        ALL_WORDS,
      );
      expect(read.allowed_actions).toEqual(['CANCEL', 'MARK_EN_ROUTE']);
      expect(JSON.stringify(read)).not.toMatch(/POLICY|RESCHEDULE_LIMIT|reason/);
    }
    // and the command refuses with no active version, as the list said
    const refused = await appRejection(
      inTx((tx) =>
        noVersion.app.commands.rescheduleAppointment(tx, {
          actor: user(visit.userId),
          operationId: randomUUID(),
          appointmentId: visit.appointmentId,
          side: 'TECHNICIAN',
          windowStartsAt: B_START,
          windowEndsAt: B_END,
        }),
      ),
    );
    expect(refused.code).toBe('FULFILLMENT_BOOKING_POLICY_UNAVAILABLE');
  });

  test('a read records no policy decision: the allowance previews, it never evaluates', async () => {
    const visit = await scheduledVisit();
    const evaluations = built.policy.requests.length;
    const previews = built.policy.previews.length;
    await app().queries.getTechnicianAppointment(visit.userId, visit.appointmentId, ALL_WORDS);
    await app().queries.listMyAppointments(visit.userId, EVERY_ROW);
    expect(built.policy.requests.length).toBe(evaluations);
    expect(built.policy.previews.length).toBeGreaterThan(previews);
    // the preview asks exactly what the technician reschedule asks: no identifier, no window of its own
    expect(built.policy.previews.at(-1)).toMatchObject({
      policyName: 'fulfillment.scheduling',
      subject: { type: 'service_request', id: visit.requestId },
      context: { urgency: 'STANDARD', windowCount: 1, rescheduleCountBySide: 0 },
    });
  });

  test('the words need the permission the route asked for: none held, none listed; the household member and a co-owner are no party', async () => {
    const visit = await scheduledVisit();
    expect(
      (await app().queries.getTechnicianAppointment(visit.userId, visit.appointmentId, new Set()))
        .allowed_actions,
    ).toEqual([]);
    expect(
      (
        await app().queries.getTechnicianAppointment(
          visit.userId,
          visit.appointmentId,
          new Set(['MARK_EN_ROUTE']),
        )
      ).allowed_actions,
    ).toEqual(['MARK_EN_ROUTE']);
    // a household viewer who is not the requester: the commands would refuse them, so nothing is listed
    const other = await app().queries.getAppointment(
      visit.appointmentId,
      householdViewer(randomUUID()),
    );
    expect(other.allowed_actions).toEqual({
      reschedule: { windows: [] },
      cancel: { reason_codes: [] },
    });
    // the requester without the cancel permission (the route asked): nothing either
    const noKey = await app().queries.getAppointment(visit.appointmentId, {
      userId: visit.requester,
      permitted: new Set(),
    });
    expect(noKey.allowed_actions.cancel.reason_codes).toEqual([]);
  });

  test('the homeowner and the technician never see each other’s shape', async () => {
    const visit = await scheduledVisit();
    const homeowner = await app().queries.getAppointment(
      visit.appointmentId,
      householdViewer(visit.requester),
    );
    const technician = await app().queries.getTechnicianAppointment(
      visit.userId,
      visit.appointmentId,
      ALL_WORDS,
    );
    expect(Array.isArray(homeowner.allowed_actions)).toBe(false);
    expect(Object.keys(homeowner.allowed_actions).sort()).toEqual(['cancel', 'reschedule']);
    expect(Array.isArray(technician.allowed_actions)).toBe(true);
    const shared = [
      'allowed_actions',
      'id',
      'service_request_id',
      'state',
      'version',
      'window_ends_at',
      'window_starts_at',
    ];
    // FIX-FUL-006 review m7: the household's read carries the region's zone (its times' zone), no length
    expect(Object.keys(homeowner).sort()).toEqual([...shared, 'time_zone'].sort());
    // FIX-TECH-020: the technician's single read alone carries the zone (review m1: no arrival length here)
    expect(Object.keys(technician).sort()).toEqual([...shared, 'time_zone'].sort());
  });

  test('the current appointment of a request: none before a visit time, the replacement after a reschedule, the cancelled one after a cancel', async () => {
    const t = world.technician();
    const assigned = await world.seedAssigned(t.technicianId);
    expect((await app().queries.getServiceRequest(assigned.requestId)).current_appointment_id).toBe(
      null,
    );
    const first = await inTx((tx) =>
      app().commands.scheduleAppointment(tx, {
        actor: user(t.userId),
        operationId: randomUUID(),
        requestId: assigned.requestId,
        windowStartsAt: A_START,
        windowEndsAt: A_END,
      }),
    );
    expect((await app().queries.getServiceRequest(assigned.requestId)).current_appointment_id).toBe(
      first.data.appointment.id,
    );
    // the homeowner side reschedules: the request follows the replacement
    const second = await inTx((tx) =>
      app().commands.rescheduleAppointment(tx, {
        actor: user(assigned.requester),
        operationId: randomUUID(),
        appointmentId: first.data.appointment.id,
        side: 'HOMEOWNER',
        windowStartsAt: B_START,
        windowEndsAt: B_END,
      }),
    );
    expect(second.data.appointment.id).not.toBe(first.data.appointment.id);
    expect((await app().queries.getServiceRequest(assigned.requestId)).current_appointment_id).toBe(
      second.data.appointment.id,
    );
    await inTx((tx) =>
      app().commands.cancelAppointment(tx, {
        actor: user(assigned.requester),
        operationId: randomUUID(),
        appointmentId: second.data.appointment.id,
        side: 'HOMEOWNER',
        reasonCode: 'OTHER',
      }),
    );
    const after = await app().queries.getServiceRequest(assigned.requestId);
    expect(after.current_appointment_id).toBe(second.data.appointment.id);
    expect(Object.keys(after).sort()).toEqual(
      [
        'current_appointment_id',
        'diagnostic_case_id',
        'id',
        'postal_code',
        'property_id',
        'state',
        'state_changed_at',
        'trade_code',
        'version',
      ].sort(),
    );
  });

  describe('review M2: RESCHEDULE only when some window the command would take exists', () => {
    const words = (visit: Visit, instance = app()) =>
      instance.queries
        .getTechnicianAppointment(visit.userId, visit.appointmentId, ALL_WORDS)
        .then((r) => r.allowed_actions);
    const reschedule = (visit: Visit, start: Date, end: Date, instance = app()) =>
      appRejection(
        inTx((tx) =>
          instance.commands.rescheduleAppointment(tx, {
            actor: user(visit.userId),
            operationId: randomUUID(),
            appointmentId: visit.appointmentId,
            side: 'TECHNICIAN',
            windowStartsAt: start,
            windowEndsAt: end,
          }),
        ),
      );

    test('the homeowner windows are all in the past: not offered, and the command refuses', async () => {
      const visit = await scheduledVisit();
      world.setNow(at('2026-11-13T09:00:00Z'));
      try {
        expect(await words(visit)).toEqual(['CANCEL', 'MARK_EN_ROUTE']);
        expect((await reschedule(visit, B_START, B_END)).code).toBe(
          'FULFILLMENT_APPOINTMENT_WINDOW_INVALID',
        );
      } finally {
        world.resetClock();
      }
    });

    test('the technician has declared no availability: not offered, and the command refuses', async () => {
      const visit = await scheduledVisit();
      world.availability.set(visit.technicianId, []);
      expect(await words(visit)).toEqual(['CANCEL', 'MARK_EN_ROUTE']);
      expect((await reschedule(visit, B_START, B_END)).code).toBe(
        'FULFILLMENT_APPOINTMENT_WINDOW_INVALID',
      );
    });

    test('the pool cannot be read: not offered (no reason given), and the command refuses PORT_UNAVAILABLE', async () => {
      const visit = await scheduledVisit();
      const noPool = world.build({ noPool: true });
      const read = await noPool.app.queries.getTechnicianAppointment(
        visit.userId,
        visit.appointmentId,
        ALL_WORDS,
      );
      expect(read.allowed_actions).toEqual(['CANCEL', 'MARK_EN_ROUTE']);
      expect(JSON.stringify(read)).not.toMatch(/PORT|POOL|reason/i);
      expect((await reschedule(visit, B_START, B_END, noPool.app)).code).toBe(
        'FULFILLMENT_PORT_UNAVAILABLE',
      );
      // a pool that answers "unknown" (null) or fails is the same
      world.findingOverride.set(visit.technicianId, () => new Error('down'));
      try {
        expect(await words(visit)).toEqual(['CANCEL', 'MARK_EN_ROUTE']);
      } finally {
        world.findingOverride.delete(visit.technicianId);
      }
    });

    test('a window that exists only within the next minute: offered at that instant and taken by the command at the same instant; a minute later neither', async () => {
      // the homeowner window ends at 17:00 and the arrival window is 120 minutes: at 14:59:30 the only
      // starts are 14:59:30 to 15:00:00; the read and the command read the same clock (runtime.clock)
      const visit = await scheduledVisit();
      const late = await scheduledVisit();
      world.setNow(at('2026-11-12T14:59:30Z'));
      try {
        expect(await words(visit)).toContain('RESCHEDULE');
        const done = await inTx((tx) =>
          app().commands.rescheduleAppointment(tx, {
            actor: user(visit.userId),
            operationId: randomUUID(),
            appointmentId: visit.appointmentId,
            side: 'TECHNICIAN',
            windowStartsAt: at('2026-11-12T14:59:30Z'),
            windowEndsAt: at('2026-11-12T16:59:30Z'),
          }),
        );
        expect(done.outcome).toBe('changed');
        world.setNow(at('2026-11-12T15:00:30Z'));
        expect(await words(late)).not.toContain('RESCHEDULE');
        expect(
          (await reschedule(late, at('2026-11-12T15:00:30Z'), at('2026-11-12T17:00:30Z'))).code,
        ).toBe('FULFILLMENT_APPOINTMENT_WINDOW_INVALID');
      } finally {
        world.resetClock();
      }
    });
  });

  describe('review M3: the reads are bounded and keep outside calls out of the read transaction', () => {
    /** Counts the statements and transactions of the Fulfillment database a read uses. */
    function counting() {
      const seen = { transactions: 0, statements: 0, open: 0 };
      const database: Pick<Database, 'transaction'> = {
        transaction: (work) =>
          db().transaction(async (tx) => {
            seen.transactions += 1;
            seen.open += 1;
            // a plain wrapper (the transaction object is frozen): every statement is counted
            const counted: Transaction = {
              ...tx,
              query: (...args: Parameters<Transaction['query']>) => {
                seen.statements += 1;
                return tx.query(...args);
              },
            };
            try {
              return await work(counted);
            } finally {
              seen.open -= 1;
            }
          }),
      };
      return { seen, database };
    }

    test('a 50-row page of appointments: three statements and no policy, pool or identity call beyond one identity read, whatever the length', async () => {
      const t = world.technician();
      const visits: string[] = [];
      for (let i = 0; i < 4; i += 1) {
        const assigned = await world.seedAssigned(t.technicianId);
        const start = new Date(at('2026-11-12T09:00:00Z').getTime() + i * 2 * 3_600_000);
        visits.push(
          (
            await inTx((tx) =>
              app().commands.scheduleAppointment(tx, {
                actor: user(t.userId),
                operationId: randomUUID(),
                requestId: assigned.requestId,
                windowStartsAt: start,
                windowEndsAt: new Date(start.getTime() + 120 * 60_000),
              }),
            )
          ).data.appointment.id,
        );
      }
      const { seen, database } = counting();
      const counted = world.build({ database });
      const pool = world.calls.assessOne;
      const previews = counted.policy.previews.length;
      const standing = world.calls.standing;
      // FIX-FUL-008 GAP-1: the lists read the standing BEFORE their read transaction opens
      const openAtStanding: number[] = [];
      world.hooks.standing = () => openAtStanding.push(seen.open);
      let listed;
      try {
        listed = await counted.app.queries.listMyAppointments(t.userId, EVERY_ROW);
      } finally {
        world.hooks.standing = undefined;
      }
      expect(listed.map((a) => a.id).sort()).toEqual([...visits].sort());
      expect(seen).toMatchObject({ transactions: 1, statements: 3 });
      // one standing read per page, whatever its length, with no Fulfillment transaction open
      expect(world.calls.standing - standing).toBe(1);
      expect(openAtStanding).toEqual([0]);
      expect(counted.policy.previews.length).toBe(previews);
      expect(world.calls.assessOne).toBe(pool);
      expect(listed.every((a) => !a.allowed_actions.includes('RESCHEDULE'))).toBe(true);
    });

    test('the single read: one transaction of at most seven statements, then one preview, one values read and one pool read, none while the transaction is open', async () => {
      const visit = await scheduledVisit();
      const { seen, database } = counting();
      const counted = world.build({ database });
      const pool = world.calls.assessOne;
      const previews = counted.policy.previews.length;
      const standing = world.calls.standing;
      // the pool is asked after the read transaction closed
      const original = world.pool.assessOne.bind(world.pool);
      let openAtPool = -1;
      (world.pool as { assessOne: typeof original }).assessOne = (request, technicianId) => {
        openAtPool = seen.open;
        return original(request, technicianId);
      };
      // FIX-FUL-008 GAP-1: the single read asks the standing AFTER its read transaction closed
      const openAtStanding: number[] = [];
      world.hooks.standing = () => openAtStanding.push(seen.open);
      try {
        const read = await counted.app.queries.getTechnicianAppointment(
          visit.userId,
          visit.appointmentId,
          ALL_WORDS,
        );
        expect(read.allowed_actions).toContain('RESCHEDULE');
      } finally {
        (world.pool as { assessOne: typeof original }).assessOne = original;
        world.hooks.standing = undefined;
      }
      expect(seen.transactions).toBe(1);
      expect(seen.statements).toBeLessThanOrEqual(7);
      // FIX-TECH-020 review m1: no second preview (the single read states no arrival length)
      expect(counted.policy.previews.length - previews).toBe(1);
      expect(world.calls.assessOne - pool).toBe(1);
      expect(openAtPool).toBe(0);
      // FIX-FUL-008 GAP-1: one standing read, with no Fulfillment transaction open
      expect(world.calls.standing - standing).toBe(1);
      expect(openAtStanding).toEqual([0]);
      // and with the proof the route already made, the identity read is not repeated
      const again = counting();
      const proven = world.build({ database: again.database });
      await proven.app.queries.getTechnicianAppointment(
        visit.userId,
        visit.appointmentId,
        ALL_WORDS,
        visit.technicianId,
      );
      expect(again.seen.statements).toBeLessThanOrEqual(seen.statements);
    });

    test('a page of jobs: four statements whatever its length', async () => {
      const t = world.technician();
      for (let i = 0; i < 4; i += 1) await world.seedAssigned(t.technicianId);
      const { seen, database } = counting();
      const counted = world.build({ database });
      const standing = world.calls.standing;
      const openAtStanding: number[] = [];
      world.hooks.standing = () => openAtStanding.push(seen.open);
      let page;
      try {
        page = await counted.app.queries.listMyAssignments(t.userId, EVERY_ROW, { limit: 50 });
      } finally {
        world.hooks.standing = undefined;
      }
      expect(page.assignments).toHaveLength(4);
      expect(seen).toMatchObject({ transactions: 1, statements: 4 });
      // FIX-FUL-008 GAP-1: one standing read, before the read transaction opens
      expect(world.calls.standing - standing).toBe(1);
      expect(openAtStanding).toEqual([0]);
    });
  });

  describe('ListMyAssignments (D-7)', () => {
    test('offer-born and staff-assigned jobs of the assignee, oldest first, area level only; not a colleague, not an ended one', async () => {
      const t = world.technician();
      const colleague = world.technician();
      const offered = await world.seedAssigned(t.technicianId);
      // a staff-assigned job: the request reached manual dispatch and a person assigned it
      const manual = await world.seedOffering([t.technicianId], { offers: false });
      await inTx((tx) =>
        app().commands.escalateManualDispatch(tx, {
          actor: SYSTEM_MATCHING(),
          operationId: randomUUID(),
          requestId: manual.requestId,
          reasonCode: 'NO_ELIGIBLE_TECHNICIAN',
        }),
      );
      await inTx((tx) =>
        app().commands.assignTechnician(tx, {
          actor: user(randomUUID()),
          operationId: randomUUID(),
          requestId: manual.requestId,
          assigneeTechnicianId: t.technicianId,
        }),
      );
      const ended = await world.seedAssigned(t.technicianId);
      await sql(
        `UPDATE fulfillment.assignments
            SET ended_at = assigned_at + interval '1 minute', end_reason = 'REQUEST_CANCELLED'
          WHERE service_request_id = $1`,
        [ended.requestId],
      );
      const page = await app().queries.listMyAssignments(t.userId, EVERY_ROW, { limit: 50 });
      // the fixture clock gives every assignment the same time: the order is then the id
      expect(page.assignments.map((a) => a.service_request_id).sort()).toEqual(
        [offered.requestId, manual.requestId].sort(),
      );
      expect(page.assignments.map((a) => a.id)).toEqual(page.assignments.map((a) => a.id).sort());
      expect(page.next_after).toBeNull();
      const staffAssigned = page.assignments.find((a) => a.service_request_id === manual.requestId);
      expect(staffAssigned?.current_appointment_id).toBeNull();
      expect(staffAssigned?.availability_windows.length).toBeGreaterThan(0);
      expect(Object.keys(staffAssigned ?? {}).sort()).toEqual(
        [
          'assigned_at',
          'availability_windows',
          'arrival_window_minutes',
          'can_schedule',
          'current_appointment_id',
          'ended_at',
          'id',
          'postal_code',
          'service_region_id',
          'service_request_id',
          'time_zone',
          'trade_code',
          'version',
        ].sort(),
      );
      const request = await world.loadRequest(offered.requestId);
      const text = JSON.stringify(page);
      for (const secret of [
        request.requesterUserId,
        request.propertyId,
        request.diagnosticCaseId,
        t.technicianId,
        t.userId,
      ]) {
        expect(text).not.toContain(secret);
      }
      expect(
        (await app().queries.listMyAssignments(colleague.userId, EVERY_ROW, { limit: 50 }))
          .assignments,
      ).toEqual([]);
      expect(
        (await app().queries.listMyAssignments(randomUUID(), EVERY_ROW, { limit: 50 })).assignments,
      ).toEqual([]);
    });

    test('review m3: the item names the appointment OF THIS ASSIGNMENT and whether the scheduling state rule accepts; a cancel reopens it; a reassignment does not inherit the displaced one', async () => {
      const t = world.technician();
      const other = world.technician();
      const assigned = await world.seedAssigned(t.technicianId);
      const item = async (userId: string) =>
        (await app().queries.listMyAssignments(userId, EVERY_ROW, { limit: 50 })).assignments.find(
          (a) => a.service_request_id === assigned.requestId,
        );
      expect(await item(t.userId)).toMatchObject({
        current_appointment_id: null,
        can_schedule: true,
      });
      const scheduled = await inTx((tx) =>
        app().commands.scheduleAppointment(tx, {
          actor: user(t.userId),
          operationId: randomUUID(),
          requestId: assigned.requestId,
          windowStartsAt: A_START,
          windowEndsAt: A_END,
        }),
      );
      expect(await item(t.userId)).toMatchObject({
        current_appointment_id: scheduled.data.appointment.id,
        can_schedule: false,
      });
      // the scheduling command agrees: a second visit on a live one is refused
      expect(
        (
          await appRejection(
            inTx((tx) =>
              app().commands.scheduleAppointment(tx, {
                actor: user(t.userId),
                operationId: randomUUID(),
                requestId: assigned.requestId,
                windowStartsAt: B_START,
                windowEndsAt: B_END,
              }),
            ),
          )
        ).code,
      ).toBe('FULFILLMENT_PRECONDITION_NOT_MET');
      await inTx((tx) =>
        app().commands.cancelAppointment(tx, {
          actor: user(t.userId),
          operationId: randomUUID(),
          appointmentId: scheduled.data.appointment.id,
          side: 'TECHNICIAN',
          reasonCode: 'OTHER',
        }),
      );
      expect(await item(t.userId)).toMatchObject({
        current_appointment_id: null,
        can_schedule: true,
      });
      // and the command takes a new visit time, as the list said
      const again = await inTx((tx) =>
        app().commands.scheduleAppointment(tx, {
          actor: user(t.userId),
          operationId: randomUUID(),
          requestId: assigned.requestId,
          windowStartsAt: B_START,
          windowEndsAt: B_END,
        }),
      );
      expect(again.outcome).toBe('created');
      // reassignment (data: no command reassigns yet, FIX-FUL-008): the new assignee's item names none
      await sql(
        `UPDATE fulfillment.assignments
            SET ended_at = assigned_at + interval '1 minute', end_reason = 'REQUEST_CANCELLED'
          WHERE service_request_id = $1`,
        [assigned.requestId],
      );
      const candidate = randomUUID();
      await sql(
        `INSERT INTO fulfillment.match_candidates (id, service_request_id, technician_id, eligibility_result, eligibility_evaluated_at)
         VALUES ($1, $2, $3, 'ELIGIBLE', now() - interval '1 minute')`,
        [candidate, assigned.requestId, other.technicianId],
      );
      await sql(
        `INSERT INTO fulfillment.assignments (id, match_candidate_id, service_request_id, technician_id, assigned_at)
         VALUES ($1, $2, $3, $4, now())`,
        [randomUUID(), candidate, assigned.requestId, other.technicianId],
      );
      expect(await item(other.userId)).toMatchObject({ current_appointment_id: null });
      expect(await item(t.userId)).toBeUndefined();
    });

    test('keyset pages bounded in SQL; a foreign cursor is an empty page; a row of an organization the caller is not authorised in is left out', async () => {
      const t = world.technician();
      const other = world.technician();
      const first = await world.seedAssigned(t.technicianId);
      const second = await world.seedAssigned(t.technicianId);
      const foreign = await world.seedAssigned(other.technicianId);
      const one = await app().queries.listMyAssignments(t.userId, EVERY_ROW, { limit: 1 });
      expect(one.assignments).toHaveLength(1);
      expect(one.next_after).toBe(one.assignments[0]?.id);
      const two = await app().queries.listMyAssignments(t.userId, EVERY_ROW, {
        limit: 1,
        after: one.next_after ?? '',
      });
      expect(two.assignments).toHaveLength(1);
      // two pages, two different jobs, together exactly the caller's two
      expect(
        [...one.assignments, ...two.assignments].map((a) => a.service_request_id).sort(),
      ).toEqual([first.requestId, second.requestId].sort());
      const three = await app().queries.listMyAssignments(t.userId, EVERY_ROW, {
        limit: 1,
        after: two.next_after ?? '',
      });
      expect(three).toEqual({ assignments: [], next_after: null });
      const foreignId = (
        await app().queries.listMyAssignments(other.userId, EVERY_ROW, { limit: 50 })
      ).assignments.find((a) => a.service_request_id === foreign.requestId)?.id;
      expect(
        await app().queries.listMyAssignments(t.userId, EVERY_ROW, {
          limit: 50,
          after: foreignId ?? '',
        }),
      ).toEqual({ assignments: [], next_after: null });
      // the route's scope said "not authorised there": nothing of that row is read
      expect(
        await app().queries.listMyAssignments(t.userId, () => Promise.resolve(undefined), {
          limit: 50,
        }),
      ).toEqual({ assignments: [], next_after: null });
      for (const limit of [0, 51, 1.5]) {
        expect(
          (await appRejection(app().queries.listMyAssignments(t.userId, EVERY_ROW, { limit })))
            .code,
        ).toBe('FULFILLMENT_REQUEST_INVALID');
      }
    });
  });

  describe('FIX-FUL-008 GAP-1: a suspended assignee', () => {
    for (const state of ['CONFIRMED', 'EN_ROUTE', 'SCHEDULED'] as const) {
      test(`${state}: no word on the single read or the list, every command refused with the stranger's code, nothing written; the homeowner side is unchanged`, async () => {
        const visit = await scheduledVisit();
        await force(visit, state, { ended: false, closed: null });
        world.suspended.add(visit.technicianId);
        try {
          const read = await app().queries.getTechnicianAppointment(
            visit.userId,
            visit.appointmentId,
            ALL_WORDS,
          );
          expect(read.allowed_actions).toEqual([]);
          const listed = (await app().queries.listMyAppointments(visit.userId, EVERY_ROW)).find(
            (a) => a.id === visit.appointmentId,
          );
          expect(listed?.allowed_actions).toEqual([]);
          for (const action of ALL_WORDS) {
            const fresh = await scheduledVisit();
            await force(fresh, state, { ended: false, closed: null });
            world.suspended.add(fresh.technicianId);
            const before = await sql(
              'SELECT state, version FROM fulfillment.appointments WHERE service_request_id = $1 ORDER BY id',
              [fresh.requestId],
            );
            expect(await accepted(fresh, 'TECHNICIAN', action), action).toBe(false);
            expect(
              await sql(
                'SELECT state, version FROM fulfillment.appointments WHERE service_request_id = $1 ORDER BY id',
                [fresh.requestId],
              ),
            ).toEqual(before);
          }
          // the homeowner's cancel is not the technician's progress: listed and accepted as before
          const home = await app().queries.getAppointment(
            visit.appointmentId,
            householdViewer(visit.requester),
          );
          const cancellable = state !== 'EN_ROUTE';
          expect(home.allowed_actions.cancel.reason_codes.length > 0).toBe(cancellable);
        } finally {
          world.suspended.delete(visit.technicianId);
        }
      });
    }

    test("the refusal is the stranger's, byte for byte: suspended assignee, displaced technician, stranger, unknown visit", async () => {
      const refusal = async (userId: string, appointmentId: string) => {
        const error = await appRejection(
          inTx((tx) =>
            app().commands.markTechnicianEnRoute(tx, {
              actor: user(userId),
              operationId: randomUUID(),
              appointmentId,
            }),
          ),
        );
        return JSON.stringify({ code: error.code, details: error.details ?? null });
      };
      const suspended = await scheduledVisit();
      world.suspended.add(suspended.technicianId);
      const displaced = await scheduledVisit();
      await force(displaced, 'CONFIRMED', { ended: true, closed: null });
      const stranger = world.technician();
      const answers = new Set([
        await refusal(suspended.userId, suspended.appointmentId),
        await refusal(displaced.userId, displaced.appointmentId),
        await refusal(stranger.userId, suspended.appointmentId),
        await refusal(suspended.userId, randomUUID()),
      ]);
      world.suspended.delete(suspended.technicianId);
      expect([...answers]).toEqual([
        JSON.stringify({ code: 'FULFILLMENT_ACTOR_NOT_PERMITTED', details: null }),
      ]);
    });

    test('schedule: refused and can_schedule false while suspended; both return when the row is ACTIVE again', async () => {
      const t = world.technician();
      const assigned = await world.seedAssigned(t.technicianId);
      const item = async () =>
        (
          await app().queries.listMyAssignments(t.userId, EVERY_ROW, { limit: 50 })
        ).assignments.find((a) => a.service_request_id === assigned.requestId);
      const schedule = () =>
        inTx((tx) =>
          app().commands.scheduleAppointment(tx, {
            actor: user(t.userId),
            operationId: randomUUID(),
            requestId: assigned.requestId,
            windowStartsAt: A_START,
            windowEndsAt: A_END,
          }),
        );
      world.suspended.add(t.technicianId);
      expect((await item())?.can_schedule).toBe(false);
      expect((await appRejection(schedule())).code).toBe('FULFILLMENT_ACTOR_NOT_PERMITTED');
      world.suspended.delete(t.technicianId);
      expect((await item())?.can_schedule).toBe(true);
      expect((await schedule()).outcome).toBe('created');
    });
  });
});
