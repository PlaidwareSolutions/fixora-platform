import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { assignmentRepository } from './assignment-repository.js';
import { matchCandidateRepository } from './match-candidate-repository.js';
import { jobOfferRepository } from './job-offer-repository.js';
import {
  appRejection,
  constraintOf,
  createAssignment,
  createOffer,
  createRequestWithCandidates,
  currentCandidate,
  evaluatedAt,
  newId,
  rejection,
  useTestDatabase,
} from './fulfillment.test-support.js';
import { write } from './sql.js';
import {
  acceptThroughRules,
  loadCandidate,
  loadOffer,
  loadRequest,
  makeOffer,
  toOffering,
} from './rules.test-support.js';
import { assignTechnician } from '../../domain/state-machines/assignment-operations.js';
import { codeOf, eligible } from '../../domain/state-machines/fixtures.test-support.js';
import {
  createJobOffer,
  offersToWithdrawForAdmission,
  withdrawOffer,
} from '../../domain/state-machines/job-offer-operations.js';

/**
 * The JobOffer and Assignment aggregates of FIX-FUL-001 against a real PostgreSQL (decisions D-3,
 * D-10, D-16): hard eligibility reached the database through the candidate foreign key (invariants 1
 * and 4), exactly one active assignment per request (invariant 2, AC-4), and one assignment per
 * offer, so a retried or racing acceptance adds nothing (invariant 3).
 */
const placeholderCount = (sql: string): number =>
  Math.max(...[...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));

describe('FIX-FUL-001: JobOffer and Assignment', () => {
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });
  const later = new Date(evaluatedAt.getTime() + 600_000);

  describe('the job offer', () => {
    test('an offer can only go to a technician admitted as a candidate of that request', async () => {
      const admitted = newId();
      const request = await inTx((tx) => createRequestWithCandidates(tx, [admitted]));
      const offer = await inTx((tx) => createOffer(tx, request, admitted));
      expect(offer).toMatchObject({
        state: 'CREATED',
        version: 1,
        offeredAt: null,
        expiresAt: null,
      });
      const unknown = await appRejection(
        inTx((tx) => jobOfferRepository.createJobOffer(tx, { matchCandidateId: newId() })),
      );
      expect(unknown.code).toBe('FULFILLMENT_MATCH_CANDIDATE_NOT_FOUND');
    });

    test('the database binds an offer to its admission: request and technician must be those of the candidate', async () => {
      const [a, b] = [newId(), newId()] as const;
      const request = await inTx((tx) => createRequestWithCandidates(tx, [a, b]));
      const other = await inTx((tx) => createRequestWithCandidates(tx, [a]));
      const candidate = await inTx((tx) => currentCandidate(tx, request, a));
      const insert = (candidateId: string, requestId: string, technicianId: string) =>
        rejection(
          inTx((tx) =>
            write(
              tx,
              `INSERT INTO fulfillment.job_offers (match_candidate_id, service_request_id, technician_id)
               VALUES ($1, $2, $3)`,
              [candidateId, requestId, technicianId],
            ),
          ),
        );
      // another technician under a's admission, another request under a's admission, a stranger
      expect(constraintOf(await insert(candidate.id, request.id, b))).toBe(
        'job_offers_candidate_fkey',
      );
      expect(constraintOf(await insert(candidate.id, other.id, a))).toBe(
        'job_offers_candidate_fkey',
      );
      expect(constraintOf(await insert(candidate.id, request.id, newId()))).toBe(
        'job_offers_candidate_fkey',
      );
      expect(constraintOf(await insert(newId(), request.id, a))).toBe('job_offers_candidate_fkey');
      const ok = await inTx((tx) => createOffer(tx, request, a));
      expect(ok.matchCandidateId).toBe(candidate.id);
    });

    test('save moves the state under the version; times are set once and fixed after', async () => {
      const technicianId = newId();
      const request = await inTx((tx) => createRequestWithCandidates(tx, [technicianId]));
      const offer = await inTx((tx) => createOffer(tx, request, technicianId));
      const offered = await inTx((tx) =>
        jobOfferRepository.saveJobOffer(tx, {
          id: offer.id,
          state: 'OFFERED',
          offeredAt: evaluatedAt,
          expiresAt: later,
          version: offer.version,
        }),
      );
      expect(offered).toMatchObject({ state: 'OFFERED', version: 2, expiresAt: later });
      const accepted = await inTx((tx) =>
        jobOfferRepository.saveJobOffer(tx, {
          id: offer.id,
          state: 'ACCEPTED',
          respondedAt: later,
          version: offered.version,
        }),
      );
      expect(accepted).toMatchObject({
        state: 'ACCEPTED',
        version: 3,
        offeredAt: evaluatedAt,
        expiresAt: later,
      });
      const stale = await appRejection(
        inTx((tx) =>
          jobOfferRepository.saveJobOffer(tx, {
            id: offer.id,
            state: 'DECLINED',
            respondedAt: later,
            version: 2,
          }),
        ),
      );
      expect(stale.code).toBe('VERSION_CONFLICT');
      const earlier = await rejection(
        inTx((tx) =>
          write(tx, 'UPDATE fulfillment.job_offers SET offered_at = $2 WHERE id = $1', [
            offer.id,
            new Date(evaluatedAt.getTime() - 1),
          ]),
        ),
      );
      expect(constraintOf(earlier)).toBe('job_offers_times_fixed');
      const moved = await rejection(
        inTx((tx) =>
          write(tx, 'UPDATE fulfillment.job_offers SET expires_at = $2 WHERE id = $1', [
            offer.id,
            new Date(later.getTime() + 1),
          ]),
        ),
      );
      expect(constraintOf(moved)).toBe('job_offers_times_fixed');
      const missing = await appRejection(
        inTx((tx) =>
          jobOfferRepository.saveJobOffer(tx, { id: newId(), state: 'WITHDRAWN', version: 1 }),
        ),
      );
      expect(missing.code).toBe('FULFILLMENT_JOB_OFFER_NOT_FOUND');
    });

    test('the database keeps an offered offer dated, a response only on accept or decline, and an expiry after the offer', async () => {
      const technicianId = newId();
      const request = await inTx((tx) => createRequestWithCandidates(tx, [technicianId]));
      const offer = await inTx((tx) => createOffer(tx, request, technicianId));
      const attempt = (sql: string) =>
        rejection(
          inTx((tx) =>
            write(tx, sql, [offer.id, evaluatedAt, later].slice(0, placeholderCount(sql))),
          ),
        );
      expect(
        constraintOf(
          await attempt("UPDATE fulfillment.job_offers SET state = 'OFFERED' WHERE id = $1"),
        ),
      ).toBe('job_offers_offered_check');
      expect(
        constraintOf(
          await attempt(
            "UPDATE fulfillment.job_offers SET state = 'ACCEPTED', offered_at = $2, expires_at = $3 WHERE id = $1",
          ),
        ),
      ).toBe('job_offers_responded_check');
      expect(
        constraintOf(
          await attempt(
            'UPDATE fulfillment.job_offers SET offered_at = $3, expires_at = $2 WHERE id = $1',
          ),
        ),
      ).toBe('job_offers_expiry_order_check');
      expect(
        constraintOf(
          await attempt("UPDATE fulfillment.job_offers SET state = 'RETRACTED' WHERE id = $1"),
        ),
      ).toBe('job_offers_state_check');
    });

    test('one open offer per technician per request; a closed one lets another be made', async () => {
      const technicianId = newId();
      const request = await inTx((tx) => createRequestWithCandidates(tx, [technicianId]));
      const first = await inTx((tx) => createOffer(tx, request, technicianId));
      const duplicate = await appRejection(inTx((tx) => createOffer(tx, request, technicianId)));
      expect(duplicate.code).toBe('FULFILLMENT_WRITE_CONFLICT');
      await inTx((tx) =>
        jobOfferRepository.saveJobOffer(tx, { id: first.id, state: 'WITHDRAWN', version: 1 }),
      );
      await inTx((tx) => createOffer(tx, request, technicianId));
      expect(
        await inTx((tx) => jobOfferRepository.listOffersForRequest(tx, request.id)),
      ).toHaveLength(2);
    });

    test('identity columns are fixed; a technician lists open offers soonest expiry first', async () => {
      const technicianId = newId();
      const [r1, r2] = await Promise.all([
        inTx((tx) => createRequestWithCandidates(tx, [technicianId])),
        inTx((tx) => createRequestWithCandidates(tx, [technicianId])),
      ]);
      const o1 = await inTx((tx) => createOffer(tx, r1, technicianId));
      const o2 = await inTx((tx) => createOffer(tx, r2, technicianId));
      await inTx((tx) =>
        jobOfferRepository.saveJobOffer(tx, {
          id: o1.id,
          state: 'OFFERED',
          offeredAt: evaluatedAt,
          expiresAt: new Date(later.getTime() + 60_000),
          version: 1,
        }),
      );
      await inTx((tx) =>
        jobOfferRepository.saveJobOffer(tx, {
          id: o2.id,
          state: 'OFFERED',
          offeredAt: evaluatedAt,
          expiresAt: later,
          version: 1,
        }),
      );
      const listed = await inTx((tx) =>
        jobOfferRepository.listOffersForTechnician(tx, [technicianId], ['OFFERED'], 10),
      );
      expect(listed.map((o) => o.id)).toEqual([o2.id, o1.id]);
      // an offer whose expiry is not after `liveAt` is excluded IN SQL, before the limit (a limit of 1
      // still returns the live one), and several technician rows are one IN list
      const live = await inTx((tx) =>
        jobOfferRepository.listOffersForTechnician(
          tx,
          [technicianId, newId()],
          ['OFFERED'],
          1,
          later,
        ),
      );
      expect(live.map((o) => o.id)).toEqual([o1.id]);
      expect(
        await inTx((tx) =>
          jobOfferRepository.listOffersForTechnician(tx, [technicianId], ['EXPIRED'], 10),
        ),
      ).toEqual([]);
      await expect(
        inTx((tx) => jobOfferRepository.listOffersForTechnician(tx, [technicianId], [], 10)),
      ).rejects.toThrow(TypeError);
      const swapped = await rejection(
        inTx((tx) =>
          write(tx, 'UPDATE fulfillment.job_offers SET technician_id = $2 WHERE id = $1', [
            o1.id,
            newId(),
          ]),
        ),
      );
      expect(constraintOf(swapped)).toBe('job_offers_identity_fixed');
    });
  });

  describe('the assignment (invariant 2)', () => {
    test('a second active assignment for one request is refused on a real PostgreSQL, and a chosen technician must be a candidate', async () => {
      const [a, b] = [newId(), newId()] as const;
      const request = await inTx((tx) => createRequestWithCandidates(tx, [a, b]));
      const first = await inTx((tx) => createAssignment(tx, request, a));
      expect(first).toMatchObject({ endedAt: null, jobOfferId: null, version: 1 });
      const second = await appRejection(inTx((tx) => createAssignment(tx, request, b)));
      expect(second.code).toBe('FULFILLMENT_WRITE_CONFLICT');
      expect(constraintOf(second)).toBe('assignments_one_active_per_request_key');
      expect(
        (await inTx((tx) => assignmentRepository.loadActiveAssignment(tx, request.id)))?.id,
      ).toBe(first.id);
      // a technician who was never admitted cannot be assigned (invariants 1 and 4), checked on a
      // request with no active assignment so the exclusivity index does not answer first
      const technicianId = newId();
      const open = await inTx((tx) => createRequestWithCandidates(tx, [technicianId]));
      const stranger = await appRejection(
        inTx((tx) =>
          assignmentRepository.createAssignment(tx, {
            matchCandidateId: newId(),
            assignedAt: evaluatedAt,
          }),
        ),
      );
      expect(stranger.code).toBe('FULFILLMENT_MATCH_CANDIDATE_NOT_FOUND');
      // the database holds the same rule against a writer that skips the repository: a's admission
      // cannot carry another technician or another request
      // (on requests with no active assignment, so the exclusivity index does not answer first)
      const probed = await inTx((tx) => createRequestWithCandidates(tx, [a, b]));
      const candidate = await inTx((tx) => currentCandidate(tx, probed, a));
      for (const [requestId, technician] of [
        [probed.id, b],
        [open.id, a],
        [open.id, technicianId],
      ] as const) {
        const error = await rejection(
          inTx((tx) =>
            write(
              tx,
              `INSERT INTO fulfillment.assignments
                 (match_candidate_id, service_request_id, technician_id, assigned_at)
               VALUES ($1, $2, $3, now())`,
              [candidate.id, requestId, technician],
            ),
          ),
        );
        expect(constraintOf(error)).toBe('assignments_candidate_fkey');
      }
    });

    test('two simultaneous assignments of one request produce exactly one', async () => {
      const [a, b] = [newId(), newId()] as const;
      const request = await inTx((tx) => createRequestWithCandidates(tx, [a, b]));
      const results = await Promise.allSettled([
        db().transaction((tx) => createAssignment(tx, request, a)),
        db().transaction((tx) => createAssignment(tx, request, b)),
        db().transaction((tx) => createAssignment(tx, request, a)),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const result of results) {
        if (result.status === 'rejected') {
          expect((result.reason as { code?: string }).code).toBe('FULFILLMENT_WRITE_CONFLICT');
        }
      }
      const rows = await inTx((tx) =>
        tx.query('SELECT id FROM fulfillment.assignments WHERE service_request_id = $1', [
          request.id,
        ]),
      );
      expect(rows.rows).toHaveLength(1);
    });

    test('an ended assignment frees the request for another, and stays ended', async () => {
      const [a, b] = [newId(), newId()] as const;
      const request = await inTx((tx) => createRequestWithCandidates(tx, [a, b]));
      const first = await inTx((tx) => createAssignment(tx, request, a));
      const ended = await inTx((tx) =>
        assignmentRepository.endAssignment(tx, {
          id: first.id,
          endedAt: later,
          version: first.version,
          reason: 'STAFF_TAKEOVER',
        }),
      );
      expect(ended).toMatchObject({ endedAt: later, endReason: 'STAFF_TAKEOVER', version: 2 });
      expect(first.endReason).toBeNull();
      // FIX-FUL-008 D-9: the last ended assignment of the request is the one the takeover event names
      expect(
        (await inTx((tx) => assignmentRepository.loadLastEndedAssignment(tx, request.id)))?.id,
      ).toBe(first.id);
      expect(
        await inTx((tx) => assignmentRepository.loadActiveAssignment(tx, request.id)),
      ).toBeUndefined();
      const second = await inTx((tx) => createAssignment(tx, request, b));
      expect(second.technicianId).toBe(b);
      const stale = await appRejection(
        inTx((tx) =>
          assignmentRepository.endAssignment(tx, {
            id: first.id,
            endedAt: later,
            version: 1,
            reason: 'REQUEST_CANCELLED',
          }),
        ),
      );
      expect(stale.code).toBe('VERSION_CONFLICT');
      for (const sql of [
        'UPDATE fulfillment.assignments SET ended_at = NULL WHERE id = $1',
        "UPDATE fulfillment.assignments SET ended_at = ended_at + interval '1 second' WHERE id = $1",
      ]) {
        expect(constraintOf(await rejection(inTx((tx) => write(tx, sql, [first.id]))))).toBe(
          'assignments_ended_fixed',
        );
      }
      // FIX-FUL-008 D-9: the reason is fixed once set, closed, and paired with the end
      expect(
        constraintOf(
          await rejection(
            inTx((tx) =>
              write(
                tx,
                "UPDATE fulfillment.assignments SET end_reason = 'REQUEST_CANCELLED' WHERE id = $1",
                [first.id],
              ),
            ),
          ),
        ),
      ).toBe('assignments_end_reason_fixed');
      expect(
        constraintOf(
          await rejection(
            inTx((tx) =>
              write(
                tx,
                "UPDATE fulfillment.assignments SET end_reason = 'STAFF_TAKEOVER' WHERE id = $1",
                [second.id],
              ),
            ),
          ),
        ),
      ).toBe('assignments_end_reason_with_end_check');
      expect(
        constraintOf(
          await rejection(
            inTx((tx) =>
              write(
                tx,
                "UPDATE fulfillment.assignments SET ended_at = $2, end_reason = 'GUESSED' WHERE id = $1",
                [second.id, later],
              ),
            ),
          ),
        ),
      ).toBe('assignments_end_reason_check');
      // review m2: one direction only for this release (the pre-deploy window): an end with no
      // reason is still accepted, as the code before this migration writes it; the full pairing is
      // hand-off H-5. Proven on a throwaway transaction, rolled back
      await expect(
        db().transaction(async (tx) => {
          await write(tx, 'UPDATE fulfillment.assignments SET ended_at = $2 WHERE id = $1', [
            second.id,
            later,
          ]);
          throw new Error('rollback');
        }),
      ).rejects.toThrow('rollback');
      const early = await rejection(
        inTx((tx) =>
          write(
            tx,
            "UPDATE fulfillment.assignments SET ended_at = $2, end_reason = 'REQUEST_CANCELLED' WHERE id = $1",
            [second.id, new Date(evaluatedAt.getTime() - 1000)],
          ),
        ),
      );
      expect(constraintOf(early)).toBe('assignments_ended_check');
      const missing = await appRejection(
        inTx((tx) =>
          assignmentRepository.endAssignment(tx, {
            id: newId(),
            endedAt: later,
            version: 1,
            reason: 'REQUEST_CANCELLED',
          }),
        ),
      );
      expect(missing.code).toBe('FULFILLMENT_ASSIGNMENT_NOT_FOUND');
    });

    test('an offer yields at most one assignment, for its own technician and request (invariant 3)', async () => {
      const [a, b] = [newId(), newId()] as const;
      const request = await inTx((tx) => createRequestWithCandidates(tx, [a, b]));
      const offer = await inTx((tx) => createOffer(tx, request, a));
      const assignment = await inTx((tx) =>
        assignmentRepository.createAssignment(tx, {
          matchCandidateId: offer.matchCandidateId,
          jobOfferId: offer.id,
          assignedAt: evaluatedAt,
        }),
      );
      expect(assignment.jobOfferId).toBe(offer.id);
      await inTx((tx) =>
        assignmentRepository.endAssignment(tx, {
          id: assignment.id,
          endedAt: later,
          version: 1,
          reason: 'REQUEST_CANCELLED',
        }),
      );
      const retried = await appRejection(
        inTx((tx) =>
          assignmentRepository.createAssignment(tx, {
            matchCandidateId: offer.matchCandidateId,
            jobOfferId: offer.id,
            assignedAt: later,
          }),
        ),
      );
      expect(retried.code).toBe('FULFILLMENT_WRITE_CONFLICT');
      expect(constraintOf(retried)).toBe('assignments_job_offer_key');
      const otherOffer = await inTx((tx) => createOffer(tx, request, b));
      const mismatch = await appRejection(
        inTx((tx) =>
          assignmentRepository.createAssignment(tx, {
            matchCandidateId: offer.matchCandidateId,
            jobOfferId: otherOffer.id,
            assignedAt: later,
          }),
        ),
      );
      expect(mismatch.code).toBe('FULFILLMENT_WRITE_REJECTED');
      expect(constraintOf(mismatch)).toBe('assignments_offer_fkey');
    });

    /**
     * FLIPPED DELIBERATELY by FIX-FUL-003 (plan section 7, the FIX-FUL-001 hand-off, item 8): these
     * two tests used to pin that the DATABASE accepts an offer and an assignment under a WITHDRAWN
     * admission. The refusal lives in the domain rule layer (invariant 1 needs the request state and
     * a fresh eligibility finding, which no constraint can see; the repositories are domain-private,
     * so the rules are the only writer path). The schema is unchanged, so no migration was added.
     */
    test('FIX-FUL-003: the rules refuse an offer and an assignment under a WITHDRAWN admission, and write nothing', async () => {
      const [a, b] = [newId(), newId()] as const;
      const created = await inTx((tx) => createRequestWithCandidates(tx, [a, b]));
      const request = await inTx((tx) => toOffering(tx, created.id));
      const first = await inTx((tx) => currentCandidate(tx, created, a));
      const second = await inTx((tx) => currentCandidate(tx, created, b));

      // an offer: the admission is withdrawn before the offer is made
      await inTx((tx) => matchCandidateRepository.withdrawCandidate(tx, first.id, later));
      const withdrawnFirst = await inTx((tx) => loadCandidate(tx, first.id));
      expect(
        codeOf(() =>
          createJobOffer({
            request,
            candidate: withdrawnFirst,
            finding: eligible(a, created.id),
            existingOffers: [],
            now: evaluatedAt,
          }),
        ).code,
      ).toBe('FULFILLMENT_ADMISSION_WITHDRAWN');
      expect(await inTx((tx) => jobOfferRepository.listOffersForRequest(tx, created.id))).toEqual(
        [],
      );

      // an assignment: the offer was accepted, then the admission was withdrawn
      const offer = await inTx((tx) => makeOffer(tx, created.id, second.id, later));
      const accepted = await inTx((tx) => acceptThroughRules(tx, offer.id, evaluatedAt));
      await inTx((tx) => matchCandidateRepository.withdrawCandidate(tx, second.id, later));
      const reloaded = await inTx(async (tx) => ({
        request: await loadRequest(tx, created.id),
        candidate: await loadCandidate(tx, second.id),
        offer: await loadOffer(tx, accepted.id),
      }));
      const refusal = codeOf(() =>
        assignTechnician({
          ...reloaded,
          finding: eligible(b, created.id),
          activeAssignment: undefined,
          assignedAt: later,
        }),
      );
      expect(refusal.code).toBe('FULFILLMENT_ADMISSION_WITHDRAWN');
      // the write-time backstop (FIX-FUL-003 F-2): a writer that bypasses the rules is refused too
      const backstopAssignment = await appRejection(
        inTx((tx) =>
          assignmentRepository.createAssignment(tx, {
            matchCandidateId: second.id,
            assignedAt: later,
          }),
        ),
      );
      expect(backstopAssignment.code).toBe('FULFILLMENT_ADMISSION_WITHDRAWN');
      const backstopOffer = await appRejection(
        inTx((tx) => jobOfferRepository.createJobOffer(tx, { matchCandidateId: first.id })),
      );
      expect(backstopOffer.code).toBe('FULFILLMENT_ADMISSION_WITHDRAWN');
      expect(
        await inTx((tx) => assignmentRepository.loadActiveAssignment(tx, created.id)),
      ).toBeUndefined();
    });

    test('FIX-FUL-003: an open offer under a withdrawn admission is closed by a legal move, which frees the re-admission; the index is not weakened', async () => {
      const a = newId();
      const created = await inTx((tx) => createRequestWithCandidates(tx, [a]));
      await inTx((tx) => toOffering(tx, created.id));
      const first = await inTx((tx) => currentCandidate(tx, created, a));
      const open = await inTx((tx) => makeOffer(tx, created.id, first.id, later));
      await inTx((tx) => matchCandidateRepository.withdrawCandidate(tx, first.id, later));
      const current = await inTx((tx) => loadRequest(tx, created.id));
      await inTx((tx) =>
        matchCandidateRepository.addCandidates(tx, created.id, current.version, [
          { technicianId: a, eligibilityResult: 'ELIGIBLE', eligibilityEvaluatedAt: later },
        ]),
      );
      const request = await inTx((tx) => loadRequest(tx, created.id));
      const readmission = await inTx((tx) => currentCandidate(tx, created, a));
      const offers = await inTx((tx) => jobOfferRepository.listOffersForRequest(tx, created.id));

      // the rules name the obstacle ...
      expect(
        codeOf(() =>
          createJobOffer({
            request,
            candidate: readmission,
            finding: { ...eligible(a, created.id), evaluatedAt: later },
            existingOffers: offers,
            now: later,
          }),
        ),
      ).toEqual({ code: 'FULFILLMENT_OPEN_OFFER_EXISTS', details: { other_admission: true } });
      // ... and the database index still blocks a writer that bypasses them
      const blocked = await appRejection(
        inTx((tx) => jobOfferRepository.createJobOffer(tx, { matchCandidateId: readmission.id })),
      );
      expect(constraintOf(blocked)).toBe('job_offers_one_open_per_technician_key');

      // closing the old offer is a legal move; then the re-admission can be offered
      const toClose = offersToWithdrawForAdmission(offers, first.id);
      expect(toClose.map((o) => o.id)).toEqual([open.id]);
      for (const stale of toClose) {
        await inTx((tx) =>
          jobOfferRepository.saveJobOffer(
            tx,
            withdrawOffer(stale, { reasonCode: 'ADMISSION_WITHDRAWN' }).change,
          ),
        );
      }
      const next = await inTx((tx) =>
        makeOffer(tx, created.id, readmission.id, new Date(later.getTime() + 3_600_000)),
      );
      expect(next).toMatchObject({ state: 'OFFERED', matchCandidateId: readmission.id });
    });

    test('an assignment rests on an offer made under its own admission, even after a re-admission', async () => {
      const a = newId();
      const request = await inTx((tx) => createRequestWithCandidates(tx, [a]));
      const first = await inTx((tx) => currentCandidate(tx, request, a));
      const offer = await inTx((tx) => createOffer(tx, request, a));
      await inTx((tx) => matchCandidateRepository.withdrawCandidate(tx, first.id, later));
      const version = await inTx((tx) =>
        matchCandidateRepository.addCandidates(tx, request.id, request.version + 1, [
          { technicianId: a, eligibilityResult: 'ELIGIBLE', eligibilityEvaluatedAt: later },
        ]),
      );
      expect(version).toBe(request.version + 2);
      const second = await inTx((tx) => currentCandidate(tx, request, a));
      expect(second.id).not.toBe(first.id);
      const wrong = await appRejection(
        inTx((tx) =>
          assignmentRepository.createAssignment(tx, {
            matchCandidateId: second.id,
            jobOfferId: offer.id,
            assignedAt: later,
          }),
        ),
      );
      expect(constraintOf(wrong)).toBe('assignments_offer_candidate_fkey');
    });

    test('identity columns are fixed after insert', async () => {
      const a = newId();
      const request = await inTx((tx) => createRequestWithCandidates(tx, [a]));
      const assignment = await inTx((tx) => createAssignment(tx, request, a));
      for (const [column, value] of [
        ['technician_id', newId()],
        ['assigned_at', later],
        ['service_request_id', newId()],
      ] as const) {
        const error = await rejection(
          inTx((tx) =>
            write(tx, `UPDATE fulfillment.assignments SET ${column} = $2 WHERE id = $1`, [
              assignment.id,
              value,
            ]),
          ),
        );
        expect(constraintOf(error), column).toBe('assignments_identity_fixed');
      }
    });
  });
});
