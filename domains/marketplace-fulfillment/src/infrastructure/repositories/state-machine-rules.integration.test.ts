import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  assignTechnician,
  dispatchTechnicianManually,
} from '../../domain/state-machines/assignment-operations.js';
import { codeOf, eligible, ineligible } from '../../domain/state-machines/fixtures.test-support.js';
import {
  scheduleAppointment,
  openAppointment,
} from '../../domain/state-machines/appointment-operations.js';
import { escalateToManualDispatch } from '../../domain/state-machines/service-request-operations.js';
import { appointmentRepository } from './appointment-repository.js';
import { assignmentRepository } from './assignment-repository.js';
import {
  appRejection,
  createRequestWithCandidates,
  currentCandidate,
  evaluatedAt,
  newId,
  useTestDatabase,
} from './fulfillment.test-support.js';
import { jobOfferRepository } from './job-offer-repository.js';
import {
  acceptThroughRules,
  loadCandidate,
  loadOffer,
  loadRequest,
  makeOffer,
  toOffering,
} from './rules.test-support.js';
import { serviceRequestRepository } from './service-request-repository.js';

/**
 * FIX-FUL-003 against a real PostgreSQL: the pure rules driving the FIX-FUL-001 repositories the way
 * FIX-FUL-002's commands will. The concurrency tests prove invariants 2 and 3 are held by a
 * compare-and-set and a unique index, not by an in-memory check.
 */
describe('FIX-FUL-003: the rules over real rows', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const expiry = new Date(evaluatedAt.getTime() + 3_600_000);
  const now = new Date(evaluatedAt.getTime() + 60_000);

  async function offeringWithOffers(technicians: readonly string[]) {
    const created = await inTx((tx) => createRequestWithCandidates(tx, technicians));
    await inTx((tx) => toOffering(tx, created.id));
    const offers = [];
    for (const technicianId of technicians) {
      const candidate = await inTx((tx) => currentCandidate(tx, created, technicianId));
      offers.push(await inTx((tx) => makeOffer(tx, created.id, candidate.id, expiry)));
    }
    return { requestId: created.id, offers };
  }

  test('request -> offer -> accept -> assign -> schedule, every write the rule returned', async () => {
    const a = newId();
    const { requestId, offers } = await offeringWithOffers([a]);
    const [offer] = offers;
    if (offer === undefined) throw new Error('no offer');
    const accepted = await inTx((tx) => acceptThroughRules(tx, offer.id, now));
    expect(accepted.state).toBe('ACCEPTED');

    const assigned = await inTx(async (tx) => {
      const request = await loadRequest(tx, requestId);
      const result = assignTechnician({
        request,
        candidate: await loadCandidate(tx, accepted.matchCandidateId),
        offer: await loadOffer(tx, accepted.id),
        finding: eligible(a),
        activeAssignment: await assignmentRepository.loadActiveAssignment(tx, requestId),
        assignedAt: now,
      });
      const assignment = await assignmentRepository.createAssignment(tx, result.assignment);
      await serviceRequestRepository.saveServiceRequest(tx, result.request);
      return assignment;
    });
    expect(assigned.jobOfferId).toBe(accepted.id);
    expect((await inTx((tx) => loadRequest(tx, requestId))).state).toBe('ASSIGNED');

    const scheduled = await inTx(async (tx) => {
      const request = await loadRequest(tx, requestId);
      const row = await appointmentRepository.createAppointment(
        tx,
        openAppointment({ request, assignment: assigned, otherAppointments: [] }),
      );
      const result = scheduleAppointment(row, {
        windowStartsAt: expiry,
        windowEndsAt: new Date(expiry.getTime() + 7_200_000),
        request,
        assignment: assigned,
        otherAppointments: [],
      });
      if (result.request === null) throw new Error('the request should move');
      await serviceRequestRepository.saveServiceRequest(tx, result.request);
      return appointmentRepository.saveAppointment(tx, result.change);
    });
    expect(scheduled.state).toBe('SCHEDULED');
    expect((await inTx((tx) => loadRequest(tx, requestId))).state).toBe('SCHEDULED');
  });

  test('an assignment needs an ACCEPTED offer: an OFFERED, DECLINED or WITHDRAWN one is refused by the rule', async () => {
    const a = newId();
    const { requestId, offers } = await offeringWithOffers([a]);
    const [offer] = offers;
    if (offer === undefined) throw new Error('no offer');
    const request = await inTx((tx) => loadRequest(tx, requestId));
    const candidate = await inTx((tx) => loadCandidate(tx, offer.matchCandidateId));
    const attempt = (o: typeof offer) =>
      codeOf(() =>
        assignTechnician({
          request,
          candidate,
          offer: o,
          finding: eligible(a),
          activeAssignment: undefined,
          assignedAt: now,
        }),
      ).code;
    expect(attempt(offer)).toBe('FULFILLMENT_OFFER_NOT_ACCEPTED');
    expect(attempt({ ...offer, state: 'DECLINED' })).toBe('FULFILLMENT_OFFER_NOT_ACCEPTED');
    expect(attempt({ ...offer, state: 'WITHDRAWN' })).toBe('FULFILLMENT_OFFER_NOT_ACCEPTED');
    expect(
      await inTx((tx) => assignmentRepository.loadActiveAssignment(tx, requestId)),
    ).toBeUndefined();
  });

  test('invariant 3: two technicians accepting together, exactly one wins; the other is refused and its offer is withdrawn', async () => {
    for (let round = 0; round < 5; round += 1) {
      const [a, b] = [newId(), newId()] as const;
      const { requestId, offers } = await offeringWithOffers([a, b]);
      const results = await Promise.allSettled(
        offers.map((offer) => inTx((tx) => acceptThroughRules(tx, offer.id, now))),
      );
      const won = results.filter((r) => r.status === 'fulfilled');
      const lost = results.filter((r) => r.status === 'rejected');
      expect(won, `round ${String(round)}`).toHaveLength(1);
      expect(lost).toHaveLength(1);
      // Which refusal the loser meets depends on timing: it read before the winner committed (the
      // claim is a stale compare-and-set), or after (its offer is already WITHDRAWN). Both are refusals.
      expect(['VERSION_CONFLICT', 'FULFILLMENT_INVALID_STATE_TRANSITION']).toContain(
        (lost[0]?.reason as { code?: string } | undefined)?.code,
      );
      const final = await inTx((tx) => jobOfferRepository.listOffersForRequest(tx, requestId));
      expect(final.map((o) => o.state).sort()).toEqual(['ACCEPTED', 'WITHDRAWN']);
    }
  });

  test('invariant 3: one technician accepting the same offer twice together is accepted once', async () => {
    const a = newId();
    const { requestId, offers } = await offeringWithOffers([a]);
    const [offer] = offers;
    if (offer === undefined) throw new Error('no offer');
    const results = await Promise.allSettled([
      inTx((tx) => acceptThroughRules(tx, offer.id, now)),
      inTx((tx) => acceptThroughRules(tx, offer.id, now)),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const stored = await inTx((tx) => jobOfferRepository.listOffersForRequest(tx, requestId));
    expect(stored.map((o) => o.state)).toEqual(['ACCEPTED']);
    // a retry after the commit is the invalid-transition refusal, never a second acceptance
    const retry = await appRejection(inTx((tx) => acceptThroughRules(tx, offer.id, now)));
    expect(retry.code).toBe('FULFILLMENT_INVALID_STATE_TRANSITION');
  });

  async function manualDispatchRequest(technicians: readonly string[]) {
    const created = await inTx((tx) => createRequestWithCandidates(tx, technicians));
    await inTx((tx) => toOffering(tx, created.id));
    await inTx(async (tx) => {
      const request = await loadRequest(tx, created.id);
      await serviceRequestRepository.saveServiceRequest(
        tx,
        escalateToManualDispatch(request).change,
      );
    });
    return created;
  }

  const dispatch = (
    requestId: string,
    technicianId: string,
    candidateId: string,
    finding: unknown,
  ) =>
    inTx(async (tx) => {
      const request = await loadRequest(tx, requestId);
      const result = dispatchTechnicianManually({
        actor: { kind: 'OPERATIONS', userId: newId() },
        request,
        candidate: await loadCandidate(tx, candidateId),
        finding,
        activeAssignment: await assignmentRepository.loadActiveAssignment(tx, requestId),
        assignedAt: now,
      });
      const assignment = await assignmentRepository.createAssignment(tx, result.assignment);
      await serviceRequestRepository.saveServiceRequest(tx, result.request);
      return { assignment, technicianId };
    });

  test('invariant 6: manual dispatch of an ineligible technician is refused and writes nothing', async () => {
    const a = newId();
    const created = await manualDispatchRequest([a]);
    const candidate = await inTx((tx) => currentCandidate(tx, created, a));
    await expect(
      dispatch(created.id, a, candidate.id, ineligible(a, ['INSURANCE'])),
    ).rejects.toMatchObject({
      code: 'FULFILLMENT_NOT_ELIGIBLE',
    });
    expect(
      await inTx((tx) => assignmentRepository.loadActiveAssignment(tx, created.id)),
    ).toBeUndefined();
    expect((await inTx((tx) => loadRequest(tx, created.id))).state).toBe('MANUAL_DISPATCH');
    const ok = await dispatch(created.id, a, candidate.id, eligible(a));
    expect(ok.assignment.jobOfferId).toBeNull();
    expect((await inTx((tx) => loadRequest(tx, created.id))).state).toBe('ASSIGNED');
  });

  test('invariant 2: two manual dispatches together leave exactly one active assignment', async () => {
    for (let round = 0; round < 5; round += 1) {
      const [a, b] = [newId(), newId()] as const;
      const created = await manualDispatchRequest([a, b]);
      const [ca, cb] = await Promise.all([
        inTx((tx) => currentCandidate(tx, created, a)),
        inTx((tx) => currentCandidate(tx, created, b)),
      ]);
      const results = await Promise.allSettled([
        dispatch(created.id, a, ca.id, eligible(a)),
        dispatch(created.id, b, cb.id, eligible(b)),
      ]);
      expect(
        results.filter((r) => r.status === 'fulfilled'),
        `round ${String(round)}`,
      ).toHaveLength(1);
      const active = await inTx((tx) => assignmentRepository.loadActiveAssignment(tx, created.id));
      expect(active).toBeDefined();
      expect((await inTx((tx) => loadRequest(tx, created.id))).state).toBe('ASSIGNED');
    }
  });
});
