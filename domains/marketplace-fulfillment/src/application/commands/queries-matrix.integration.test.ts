import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/fulfillment.test-support.js';
import { EVERY_ROW, householdViewer } from './application.test-support.js';
import { createFixtures, proofWorld } from './proving.test-support.js';

/**
 * FIX-FUL-005 (plan D-2, D-3, D-6): every Fulfillment QUERY against every actor kind that the query
 * takes, and a leak scan of every technician-facing answer. Specification section 8 lists seven
 * queries; FUL-002 added three list queries. The ones that take no actor (the route authorises the resource and
 * the answer is staff or requester data, never technician data) are listed with the reason.
 * The six that take a user or a viewer are proved here: the owner of the resource passes, everyone else is
 * refused alike (an unknown id and another person's resource give the same answer: no existence
 * oracle), and a list names only the caller's own rows.
 */
const NOT_PERMITTED = 'FULFILLMENT_ACTOR_NOT_PERMITTED';

describe('FIX-FUL-005: queries by actor kind, and what a technician is shown', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = proofWorld({ db, bare, readOutbox: readOutboxEvents });
  let app = undefined as unknown as ReturnType<typeof world.build>['app'];
  beforeAll(() => {
    app = world.build().app;
  });
  const fx = createFixtures(world, () => app);

  test('the query inventory: thirteen take a user or a viewer; six take none and are authorised at the route', () => {
    const takesNoActor = [
      'getServiceRequest',
      'getMatchCandidates',
      'listOpenDispatchExceptions',
      // FIX-OPSW-006: one request for dispatch staff, the fields of an exceptions entry
      'getDispatchRequest',
      'getTechnicianEta',
      // FIX-FUL-006: computed from the policies and the case the route read; no Fulfillment row
      'getBookingOffer',
    ];
    const takesActor = [
      'getJobOffer',
      'listMyJobOffers',
      'getAssignment',
      'getAppointment',
      'listMyAppointments',
      'listMyServiceRequests',
      // FIX-FUL-007
      'appointmentAssignee',
      'getTechnicianAppointment',
      // OD-W4-09: the same proof again, and the technician's standing
      'discloseCustomer',
      'listMyAssignments',
      // FIX-FUL-006: the caller's own requests of one case
      'listCaseServiceRequests',
      // authorised at the route; the user only leaves out their own technician records and is audited
      'listTechniciansForRequest',
      // G-FUL-002-1: authorised at the route; the user only tells whose endings are the reader's own
      'listVisitsForStaff',
    ];
    expect(Object.keys(app.queries).sort()).toEqual([...takesNoActor, ...takesActor].sort());
  });

  const refusedAlike = async (promise: Promise<unknown>) => (await appRejection(promise)).code;

  test('getJobOffer: only the offered technician; another technician, a homeowner, staff, a user with no row and an unknown id are refused alike', async () => {
    const ctx = await fx.offering();
    const offerId = ctx.offerId ?? '';
    expect((await app.queries.getJobOffer(ctx.offeredTech.userId, offerId)).id).toBe(offerId);
    for (const who of [ctx.otherTech.userId, ctx.requester, randomUUID()]) {
      expect(await refusedAlike(app.queries.getJobOffer(who, offerId))).toBe(NOT_PERMITTED);
    }
    expect(await refusedAlike(app.queries.getJobOffer(ctx.offeredTech.userId, randomUUID()))).toBe(
      NOT_PERMITTED,
    );
    expect(await refusedAlike(app.queries.getJobOffer(randomUUID(), randomUUID()))).toBe(
      NOT_PERMITTED,
    );
  });

  test('getAssignment: only the assigned technician; an unassigned request, an unknown one and another technician answer alike', async () => {
    const ctx = await fx.assigned();
    expect(
      (await app.queries.getAssignment(ctx.offeredTech.userId, ctx.requestId)).service_request_id,
    ).toBe(ctx.requestId);
    for (const who of [ctx.otherTech.userId, ctx.requester, randomUUID()]) {
      expect(await refusedAlike(app.queries.getAssignment(who, ctx.requestId))).toBe(NOT_PERMITTED);
    }
    const open = await fx.offering();
    expect(
      await refusedAlike(app.queries.getAssignment(open.offeredTech.userId, open.requestId)),
    ).toBe(NOT_PERMITTED);
    expect(
      await refusedAlike(app.queries.getAssignment(ctx.offeredTech.userId, randomUUID())),
    ).toBe(NOT_PERMITTED);
  });

  test('getAppointment: the homeowner viewer (the route checked the property) or the assigned technician; no other technician, no user without a row', async () => {
    const ctx = await fx.scheduled();
    const id = ctx.appointmentId ?? '';
    expect((await app.queries.getAppointment(id, householdViewer(randomUUID()))).id).toBe(id);
    expect(
      (await app.queries.getTechnicianAppointment(ctx.offeredTech.userId, id, new Set())).id,
    ).toBe(id);
    for (const who of [ctx.otherTech.userId, ctx.requester, randomUUID()]) {
      expect(await refusedAlike(app.queries.getTechnicianAppointment(who, id, new Set()))).toBe(
        NOT_PERMITTED,
      );
    }
    expect(
      await refusedAlike(app.queries.getAppointment(randomUUID(), householdViewer(randomUUID()))),
    ).toBe(NOT_PERMITTED);
  });

  test("the three lists name only the caller's own rows; a user with no technician row and a stranger see none", async () => {
    const offerCtx = await fx.offering();
    const apptCtx = await fx.scheduled();
    const mine = await app.queries.listMyJobOffers(offerCtx.offeredTech.userId, EVERY_ROW);
    expect(mine.map((o) => o.id)).toEqual([offerCtx.offerId]);
    expect(await app.queries.listMyJobOffers(offerCtx.otherTech.userId, EVERY_ROW)).toEqual([]);
    expect(await app.queries.listMyJobOffers(randomUUID(), EVERY_ROW)).toEqual([]);

    const appointments = await app.queries.listMyAppointments(
      apptCtx.offeredTech.userId,
      EVERY_ROW,
    );
    expect(appointments.map((a) => a.id)).toContain(apptCtx.appointmentId);
    expect(await app.queries.listMyAppointments(apptCtx.otherTech.userId, EVERY_ROW)).toEqual([]);
    expect(await app.queries.listMyAppointments(randomUUID(), EVERY_ROW)).toEqual([]);

    const requests = await app.queries.listMyServiceRequests(offerCtx.requester);
    expect(requests.map((r) => r.id)).toEqual([offerCtx.requestId]);
    expect(await app.queries.listMyServiceRequests(offerCtx.offeredTech.userId)).toEqual([]);
    expect(await app.queries.listMyServiceRequests(randomUUID())).toEqual([]);
  });

  test('no technician-facing answer holds a requester, a property, a case, an address, a contact or coordinates (OD-W4-09: area level only), before and after acceptance', async () => {
    const open = await fx.offering();
    const request = await world.loadRequest(open.requestId);
    const forbidden = [request.requesterUserId, request.propertyId, request.diagnosticCaseId];
    const answers: unknown[] = [];
    answers.push(await app.queries.getJobOffer(open.offeredTech.userId, open.offerId ?? ''));
    answers.push(await app.queries.listMyJobOffers(open.offeredTech.userId, EVERY_ROW));
    // accept it, then every technician view of the same request
    await world.inTx((tx) =>
      app.commands.acceptJobOffer(tx, {
        actor: world.user(open.offeredTech.userId),
        operationId: randomUUID(),
        offerId: open.offerId ?? '',
      }),
    );
    answers.push(await app.queries.getJobOffer(open.offeredTech.userId, open.offerId ?? ''));
    answers.push(await app.queries.getAssignment(open.offeredTech.userId, open.requestId));
    const scheduled = await fx.scheduled();
    const sRequest = await world.loadRequest(scheduled.requestId);
    forbidden.push(sRequest.requesterUserId, sRequest.propertyId, sRequest.diagnosticCaseId);
    answers.push(await app.queries.listMyAppointments(scheduled.offeredTech.userId, EVERY_ROW));
    answers.push(
      await app.queries.getTechnicianAppointment(
        scheduled.offeredTech.userId,
        scheduled.appointmentId ?? '',
        new Set(),
      ),
    );
    answers.push(
      await app.queries.getAssignment(scheduled.offeredTech.userId, scheduled.requestId),
    );
    const text = JSON.stringify(answers);
    for (const value of forbidden) expect(text).not.toContain(value);
    expect(text).not.toMatch(
      /latitude|longitude|coordinates|street|address|phone|e-?mail|requester|property_id|diagnostic_case|display_name|"name"/i,
    );
    // and the staff views carry ids of the request only
    const staff = JSON.stringify([
      await app.queries.getMatchCandidates(open.requestId),
      await app.queries.listOpenDispatchExceptions(),
      await app.queries.getDispatchRequest(open.requestId),
    ]);
    // G-FUL-002-1: the list of live jobs, here the one whose technician was suspended
    const live = await fx.assigned();
    const liveRequest = await world.loadRequest(live.requestId);
    world.suspended.add(live.offeredTech.technicianId);
    const visits = await app.queries.listVisitsForStaff({
      userId: randomUUID(),
      readWork: () => Promise.resolve([]),
    });
    world.suspended.delete(live.offeredTech.technicianId);
    expect(visits.visits.map((visit) => visit.service_request_id)).toContain(live.requestId);
    for (const hidden of [
      liveRequest.requesterUserId,
      liveRequest.propertyId,
      liveRequest.diagnosticCaseId,
      live.offeredTech.technicianId,
      live.offeredTech.userId,
    ]) {
      expect(JSON.stringify(visits)).not.toContain(hidden);
    }
    expect(staff).not.toContain(request.requesterUserId);
    expect(staff).not.toContain(request.propertyId);
    expect(staff).not.toContain(request.diagnosticCaseId);
    expect(staff).not.toMatch(/latitude|longitude|street|address|phone|e-?mail/i);
  });
});
