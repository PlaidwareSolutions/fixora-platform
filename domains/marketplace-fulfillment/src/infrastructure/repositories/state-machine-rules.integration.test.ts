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
import { matchCandidateRepository } from './match-candidate-repository.js';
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
import { acceptOffer, sendOffer } from '../../domain/state-machines/job-offer-operations.js';
import {
  acceptThroughRules,
  createOfferThroughRules,
  loadCandidate,
  loadOffer,
  loadRequest,
  makeOffer,
  sendOfferThroughRules,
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
        finding: eligible(a, requestId),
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
          finding: eligible(a, requestId),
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
      // Which refusal the loser meets depends on where the winner's commit lands among its reads:
      // every read stale -> the claim's compare-and-set fails (VERSION_CONFLICT); its own offer
      // read fresh, already WITHDRAWN -> the transition refuses; its own offer read stale but the
      // sibling list fresh, showing the winner ACCEPTED -> requireNoAcceptedOffer refuses. All
      // three are refusals of the same doomed acceptance.
      expect([
        'VERSION_CONFLICT',
        'FULFILLMENT_INVALID_STATE_TRANSITION',
        'FULFILLMENT_OFFER_ALREADY_ACCEPTED',
      ]).toContain((lost[0]?.reason as { code?: string } | undefined)?.code);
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
      dispatch(created.id, a, candidate.id, ineligible(a, ['INSURANCE'], created.id)),
    ).rejects.toMatchObject({
      code: 'FULFILLMENT_NOT_ELIGIBLE',
    });
    expect(
      await inTx((tx) => assignmentRepository.loadActiveAssignment(tx, created.id)),
    ).toBeUndefined();
    expect((await inTx((tx) => loadRequest(tx, created.id))).state).toBe('MANUAL_DISPATCH');
    const ok = await dispatch(created.id, a, candidate.id, eligible(a, created.id));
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
        dispatch(created.id, a, ca.id, eligible(a, created.id)),
        dispatch(created.id, b, cb.id, eligible(b, created.id)),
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

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const states = (offers: readonly { state: string }[]) => offers.map((o) => o.state).sort();
  /**
   * What an acceptance must leave none of: an offer that could still be accepted. A late creation can
   * leave a CREATED offer beside the ACCEPTED one (reviewer Q1); it can never be sent, so it is
   * inert, and FIX-FUL-002 withdraws such leftovers in the acceptance transaction. The invariant is
   * therefore "no OFFERED beside ACCEPTED", and `assertInert` proves the CREATED ones unsendable.
   */
  const open = (offers: readonly { state: string }[]) =>
    offers.filter((o) => o.state === 'OFFERED');
  const assertInert = async (offers: readonly { id: string; state: string }[]) => {
    if (!offers.some((o) => o.state === 'ACCEPTED')) return;
    for (const leftover of offers.filter((o) => o.state === 'CREATED')) {
      await expect(
        inTx((tx) => sendOfferThroughRules(tx, leftover.id, expiry)),
      ).rejects.toMatchObject({
        code: 'FULFILLMENT_OFFER_ALREADY_ACCEPTED',
      });
    }
  };

  describe('F-1: acceptance is exclusive (reviewer probes P1 and P2)', () => {
    test('P1 sequential: a second offer cannot be made after an acceptance, and one forced in cannot be accepted', async () => {
      const [a, c] = [newId(), newId()] as const;
      const created = await inTx((tx) => createRequestWithCandidates(tx, [a, c]));
      await inTx((tx) => toOffering(tx, created.id));
      const ca = await inTx((tx) => currentCandidate(tx, created, a));
      const cc = await inTx((tx) => currentCandidate(tx, created, c));
      const oa = await inTx((tx) => makeOffer(tx, created.id, ca.id, expiry));
      await inTx((tx) => acceptThroughRules(tx, oa.id, now));
      // the rule refuses to make or send the second offer
      await expect(inTx((tx) => makeOffer(tx, created.id, cc.id, expiry))).rejects.toMatchObject({
        code: 'FULFILLMENT_OFFER_ALREADY_ACCEPTED',
      });
      // a writer that bypasses the creation rule still cannot get it accepted
      const forced = await inTx(async (tx) => {
        const row = await jobOfferRepository.createJobOffer(tx, { matchCandidateId: cc.id });
        return jobOfferRepository.saveJobOffer(tx, {
          id: row.id,
          state: 'OFFERED',
          offeredAt: evaluatedAt,
          expiresAt: expiry,
          version: row.version,
        });
      });
      await expect(inTx((tx) => acceptThroughRules(tx, forced.id, now))).rejects.toMatchObject({
        code: 'FULFILLMENT_OFFER_ALREADY_ACCEPTED',
      });
      const final = await inTx((tx) => jobOfferRepository.listOffersForRequest(tx, created.id));
      expect(final.filter((o) => o.state === 'ACCEPTED')).toHaveLength(1);
    });

    test('P2 race: an acceptance and the creation of an offer for another technician never leave an open offer beside an accepted one', async () => {
      const outcomes = new Set<string>();
      for (let round = 0; round < 12; round += 1) {
        const [a, c] = [newId(), newId()] as const;
        const created = await inTx((tx) => createRequestWithCandidates(tx, [a, c]));
        await inTx((tx) => toOffering(tx, created.id));
        const ca = await inTx((tx) => currentCandidate(tx, created, a));
        const cc = await inTx((tx) => currentCandidate(tx, created, c));
        const oa = await inTx((tx) => makeOffer(tx, created.id, ca.id, expiry));
        // alternate which side reads first and which commits first
        const acceptPause = round % 2 === 0 ? () => sleep(40) : undefined;
        const createPause = round % 2 === 0 ? undefined : () => sleep(40);
        const results = await Promise.allSettled([
          inTx((tx) => acceptThroughRules(tx, oa.id, now, acceptPause)),
          inTx((tx) => createOfferThroughRules(tx, created.id, cc.id, createPause)),
        ]);
        const final = await inTx((tx) => jobOfferRepository.listOffersForRequest(tx, created.id));
        const accepted = final.filter((o) => o.state === 'ACCEPTED');
        expect(accepted.length, `round ${String(round)}`).toBeLessThanOrEqual(1);
        if (accepted.length === 1) {
          expect(open(final), `round ${String(round)}: ${states(final).join(',')}`).toEqual([]);
        }
        await assertInert(final);
        expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
        outcomes.add(states(final).join(','));
      }
      // both orders happened at least once, so the race was real
      expect(outcomes.size).toBeGreaterThan(1);
    });

    test('P2b race: an acceptance and the sending of a second offer are serialised the same way', async () => {
      for (let round = 0; round < 6; round += 1) {
        const [a, c] = [newId(), newId()] as const;
        const created = await inTx((tx) => createRequestWithCandidates(tx, [a, c]));
        await inTx((tx) => toOffering(tx, created.id));
        const ca = await inTx((tx) => currentCandidate(tx, created, a));
        const cc = await inTx((tx) => currentCandidate(tx, created, c));
        const oa = await inTx((tx) => makeOffer(tx, created.id, ca.id, expiry));
        const oc = await inTx((tx) => createOfferThroughRules(tx, created.id, cc.id));
        await Promise.allSettled([
          inTx((tx) =>
            acceptThroughRules(tx, oa.id, now, round % 2 === 0 ? () => sleep(40) : undefined),
          ),
          inTx(async (tx) => {
            if (round % 2 === 1) await sleep(40);
            return sendOfferThroughRules(tx, oc.id, expiry);
          }),
        ]);
        const final = await inTx((tx) => jobOfferRepository.listOffersForRequest(tx, created.id));
        if (final.some((o) => o.state === 'ACCEPTED')) {
          expect(open(final), `round ${String(round)}: ${states(final).join(',')}`).toEqual([]);
        }
        await assertInert(final);
      }
    });

    test('Q1 (reviewer): an acceptance that read the sibling list first, a creation committing, then a send that read before the acceptance committed', async () => {
      const [a, c] = [newId(), newId()] as const;
      const created = await inTx((tx) => createRequestWithCandidates(tx, [a, c]));
      await inTx((tx) => toOffering(tx, created.id));
      const ca = await inTx((tx) => currentCandidate(tx, created, a));
      const cc = await inTx((tx) => currentCandidate(tx, created, c));
      const oa = await inTx((tx) => makeOffer(tx, created.id, ca.id, expiry));
      const gate = () => {
        let open: () => void = () => undefined;
        const promise = new Promise<void>((resolve) => {
          open = resolve;
        });
        return { promise, open };
      };
      const [afterSiblings, creationCommitted, acceptReady, sendRead, acceptCommitted] = [
        gate(),
        gate(),
        gate(),
        gate(),
        gate(),
      ];
      // acceptance with a SIBLINGS-FIRST read order (the order FUL-002 must not use)
      const accept = inTx(async (tx) => {
        const offer = await loadOffer(tx, oa.id);
        const siblings = await jobOfferRepository.listOffersForRequest(tx, created.id);
        afterSiblings.open();
        await creationCommitted.promise;
        const request = await loadRequest(tx, created.id);
        const candidate = await loadCandidate(tx, ca.id);
        acceptReady.open();
        await sendRead.promise;
        const result = acceptOffer(offer, {
          actor: { kind: 'TECHNICIAN', technicianId: a },
          request,
          candidate,
          finding: eligible(a, created.id),
          siblingOffers: siblings,
          now,
        });
        await serviceRequestRepository.saveServiceRequest(tx, result.requestClaim);
        await jobOfferRepository.saveJobOffer(tx, result.change);
        for (const w of result.withdrawals) await jobOfferRepository.saveJobOffer(tx, w.change);
      });
      await afterSiblings.promise;
      const oc = await inTx((tx) => createOfferThroughRules(tx, created.id, cc.id));
      creationCommitted.open();
      await acceptReady.promise;
      const send = inTx(async (tx) => {
        const offer = await loadOffer(tx, oc.id);
        const request = await loadRequest(tx, created.id);
        const candidate = await loadCandidate(tx, cc.id);
        const siblings = await jobOfferRepository.listOffersForRequest(tx, created.id);
        sendRead.open();
        await acceptCommitted.promise;
        const result = sendOffer(offer, {
          request,
          candidate,
          finding: eligible(c, created.id),
          siblingOffers: siblings,
          offeredAt: now,
          expiresAt: expiry,
        });
        await serviceRequestRepository.saveServiceRequest(tx, result.requestClaim);
        await jobOfferRepository.saveJobOffer(tx, result.change);
      });
      await sendRead.promise;
      await accept;
      acceptCommitted.open();
      // the send claim is what refuses it: without it the offer would be OFFERED beside the ACCEPTED one
      await expect(send).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
      const final = await inTx((tx) => jobOfferRepository.listOffersForRequest(tx, created.id));
      expect(states(final)).toEqual(['ACCEPTED', 'CREATED']);
      await assertInert(final);
    });
  });

  describe('F-2: nothing proceeds on a withdrawn admission (reviewer probes P3, P4, P5)', () => {
    test('P3: manual dispatch that read a current admission, then the admission is withdrawn and committed', async () => {
      for (let round = 0; round < 4; round += 1) {
        const a = newId();
        const created = await manualDispatchRequest([a]);
        const ca = await inTx((tx) => currentCandidate(tx, created, a));
        const claimFirst = round % 2 === 1;
        const settled = await Promise.allSettled([
          inTx(async (tx) => {
            const request = await loadRequest(tx, created.id);
            const candidate = await loadCandidate(tx, ca.id);
            await sleep(60);
            const result = dispatchTechnicianManually({
              actor: { kind: 'OPERATIONS', userId: newId() },
              request,
              candidate,
              finding: eligible(a, created.id),
              activeAssignment: undefined,
              assignedAt: now,
            });
            // both orders of the two writes must refuse: the request claim and the write-time backstop
            if (claimFirst) await serviceRequestRepository.saveServiceRequest(tx, result.request);
            await assignmentRepository.createAssignment(tx, result.assignment);
            if (!claimFirst) await serviceRequestRepository.saveServiceRequest(tx, result.request);
          }),
          (async () => {
            await sleep(10);
            await inTx((tx) => matchCandidateRepository.withdrawCandidate(tx, ca.id, now));
          })(),
        ]);
        expect(settled[0].status, `round ${String(round)}`).toBe('rejected');
        expect((settled[0] as PromiseRejectedResult).reason).toMatchObject({
          code: claimFirst ? 'VERSION_CONFLICT' : 'FULFILLMENT_ADMISSION_WITHDRAWN',
        });
        expect(
          await inTx((tx) => assignmentRepository.loadActiveAssignment(tx, created.id)),
        ).toBeUndefined();
        expect((await inTx((tx) => loadRequest(tx, created.id))).state).toBe('MANUAL_DISPATCH');
      }
    });

    test('P4: assignTechnician after an acceptance, then the admission is withdrawn and committed', async () => {
      for (let round = 0; round < 4; round += 1) {
        const a = newId();
        const { requestId, offers } = await offeringWithOffers([a]);
        const [offer] = offers;
        if (offer === undefined) throw new Error('no offer');
        await inTx((tx) => acceptThroughRules(tx, offer.id, now));
        const claimFirst = round % 2 === 1;
        const settled = await Promise.allSettled([
          inTx(async (tx) => {
            const request = await loadRequest(tx, requestId);
            const candidate = await loadCandidate(tx, offer.matchCandidateId);
            const accepted = await loadOffer(tx, offer.id);
            await sleep(60);
            const result = assignTechnician({
              request,
              candidate,
              offer: accepted,
              finding: eligible(a, requestId),
              activeAssignment: undefined,
              assignedAt: now,
            });
            if (claimFirst) await serviceRequestRepository.saveServiceRequest(tx, result.request);
            await assignmentRepository.createAssignment(tx, result.assignment);
            if (!claimFirst) await serviceRequestRepository.saveServiceRequest(tx, result.request);
          }),
          (async () => {
            await sleep(10);
            await inTx((tx) =>
              matchCandidateRepository.withdrawCandidate(tx, offer.matchCandidateId, now),
            );
          })(),
        ]);
        expect(settled[0].status, `round ${String(round)}`).toBe('rejected');
        expect((settled[0] as PromiseRejectedResult).reason).toMatchObject({
          code: claimFirst ? 'VERSION_CONFLICT' : 'FULFILLMENT_ADMISSION_WITHDRAWN',
        });
        expect(
          await inTx((tx) => assignmentRepository.loadActiveAssignment(tx, requestId)),
        ).toBeUndefined();
      }
    });

    test('P6: the write-time backstop waits for an admission being withdrawn (row lock), then refuses', async () => {
      const [a, c] = [newId(), newId()] as const;
      const created = await manualDispatchRequest([a, c]);
      const ca = await inTx((tx) => currentCandidate(tx, created, a));
      const cc = await inTx((tx) => currentCandidate(tx, created, c));
      for (const [candidateId, write] of [
        [
          ca.id,
          (tx: Parameters<typeof loadRequest>[0]) =>
            assignmentRepository.createAssignment(tx, { matchCandidateId: ca.id, assignedAt: now }),
        ],
        [
          cc.id,
          (tx: Parameters<typeof loadRequest>[0]) =>
            jobOfferRepository.createJobOffer(tx, { matchCandidateId: cc.id }),
        ],
      ] as const) {
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        let withdrawn: () => void = () => undefined;
        const started = new Promise<void>((resolve) => {
          withdrawn = resolve;
        });
        const holder = inTx(async (tx) => {
          await matchCandidateRepository.withdrawCandidate(tx, candidateId, now);
          withdrawn();
          await gate;
        });
        await started;
        let settled = false;
        const writer = inTx(
          write as (tx: Parameters<typeof loadRequest>[0]) => Promise<unknown>,
        ).finally(() => {
          settled = true;
        });
        writer.catch(() => undefined);
        await sleep(300);
        // without the row lock the insert would read the not-yet-committed admission and succeed
        expect(settled, 'the writer must wait for the withdrawal').toBe(false);
        release();
        await holder;
        await expect(writer).rejects.toMatchObject({ code: 'FULFILLMENT_ADMISSION_WITHDRAWN' });
      }
      expect(
        await inTx((tx) => assignmentRepository.loadActiveAssignment(tx, created.id)),
      ).toBeUndefined();
    });

    test('P5: an acceptance that read a current admission fails its claim once the admission is withdrawn', async () => {
      const a = newId();
      const { requestId, offers } = await offeringWithOffers([a]);
      const [offer] = offers;
      if (offer === undefined) throw new Error('no offer');
      const settled = await Promise.allSettled([
        inTx((tx) => acceptThroughRules(tx, offer.id, now, () => sleep(60))),
        (async () => {
          await sleep(10);
          await inTx((tx) =>
            matchCandidateRepository.withdrawCandidate(tx, offer.matchCandidateId, now),
          );
        })(),
      ]);
      expect(settled[0].status).toBe('rejected');
      expect((settled[0] as PromiseRejectedResult).reason).toMatchObject({
        code: 'VERSION_CONFLICT',
      });
      const stored = await inTx((tx) => loadOffer(tx, offer.id));
      expect(stored.state).toBe('OFFERED');
      expect((await inTx((tx) => loadRequest(tx, requestId))).state).toBe('OFFERING');
    });
  });
});
