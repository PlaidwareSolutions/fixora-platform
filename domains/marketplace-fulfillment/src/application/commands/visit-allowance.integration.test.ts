import { randomUUID } from 'node:crypto';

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
    options: { readonly ended: boolean; readonly closed: boolean },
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
        `UPDATE fulfillment.assignments SET ended_at = assigned_at + interval '1 minute'
          WHERE service_request_id = $1`,
        [visit.requestId],
      );
    }
    if (options.closed) {
      await sql("UPDATE fulfillment.service_requests SET state = 'CANCELLED' WHERE id = $1", [
        visit.requestId,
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
      for (const closed of [false, true]) {
        const label = `${state}, assignment ${ended ? 'ended' : 'live'}, request ${closed ? 'cancelled' : 'open'}`;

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
          // the list and the single read agree
          expect(listed?.allowed_actions ?? []).toEqual(read.allowed_actions);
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
    for (const dto of [homeowner, technician]) {
      expect(Object.keys(dto).sort()).toEqual(
        [
          'allowed_actions',
          'id',
          'service_request_id',
          'state',
          'version',
          'window_ends_at',
          'window_starts_at',
        ].sort(),
      );
    }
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
        'id',
        'postal_code',
        'state',
        'state_changed_at',
        'trade_code',
        'version',
      ].sort(),
    );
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
          reasonCode: 'TEST_ESCALATION',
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
        `UPDATE fulfillment.assignments SET ended_at = assigned_at + interval '1 minute'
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
          'current_appointment_id',
          'ended_at',
          'id',
          'postal_code',
          'service_region_id',
          'service_request_id',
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
});
