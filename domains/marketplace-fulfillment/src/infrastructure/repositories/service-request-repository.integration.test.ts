import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { appointmentRepository } from './appointment-repository.js';
import { dispatchAttemptRepository } from './dispatch-attempt-repository.js';
import { fulfillmentDecisionRepository } from './fulfillment-decision-repository.js';
import { matchCandidateRepository } from './match-candidate-repository.js';
import { serviceRequestRepository } from './service-request-repository.js';
import {
  appRejection,
  constraintOf,
  createAssignment,
  createOffer,
  createRequestWithCandidates,
  createServiceRequest,
  currentCandidate,
  evaluatedAt,
  newId,
  rejection,
  useTestDatabase,
} from './fulfillment.test-support.js';
import { write } from './sql.js';

/**
 * The ServiceRequest aggregate of FIX-FUL-001 against a real PostgreSQL: the request, its match
 * candidates, its dispatch attempts and its fulfillment decisions (decisions D-1 to D-6).
 */
const later = new Date(evaluatedAt.getTime() + 600_000);

describe('FIX-FUL-001: the ServiceRequest aggregate', () => {
  const { db, inTx } = useTestDatabase(testing, { beforeAll, afterAll });

  describe('the request', () => {
    test('create and load round-trip; the state starts at CREATED and the version at 1', async () => {
      const created = await inTx((tx) => createServiceRequest(tx));
      expect(created).toMatchObject({ state: 'CREATED', version: 1, postalCode: '77406' });
      expect(created.serviceRegionId).toBeNull();
      const loaded = await inTx((tx) =>
        serviceRequestRepository.loadServiceRequest(tx, created.id),
      );
      expect(loaded).toEqual(created);
      expect(
        await inTx((tx) => serviceRequestRepository.loadServiceRequest(tx, newId())),
      ).toBeUndefined();
    });

    test('an area is required, and a retried create with the same id is a conflict', async () => {
      await expect(
        inTx((tx) =>
          serviceRequestRepository.createServiceRequest(tx, {
            requestedAt: evaluatedAt,
            requesterUserId: newId(),
            propertyId: newId(),
            diagnosticCaseId: newId(),
            tradeCode: 'FIXTURE_TRADE',
          }),
        ),
      ).rejects.toThrow(TypeError);
      const id = newId();
      const input = {
        id,
        requestedAt: evaluatedAt,
        requesterUserId: newId(),
        propertyId: newId(),
        diagnosticCaseId: newId(),
        tradeCode: 'FIXTURE_TRADE',
        serviceRegionId: newId(),
      };
      await inTx((tx) => serviceRequestRepository.createServiceRequest(tx, input));
      const error = await appRejection(
        inTx((tx) => serviceRequestRepository.createServiceRequest(tx, input)),
      );
      expect(error.code).toBe('FULFILLMENT_WRITE_CONFLICT');
    });

    test('a save compares and bumps the version; a stale save is VERSION_CONFLICT and writes nothing', async () => {
      const created = await inTx((tx) => createServiceRequest(tx));
      const saved = await inTx((tx) =>
        serviceRequestRepository.saveServiceRequest(tx, {
          id: created.id,
          state: 'MATCHING',
          version: created.version,
        }),
      );
      expect(saved).toMatchObject({ state: 'MATCHING', version: 2 });
      const stale = await appRejection(
        inTx((tx) =>
          serviceRequestRepository.saveServiceRequest(tx, {
            id: created.id,
            state: 'OFFERING',
            version: created.version,
          }),
        ),
      );
      expect(stale.code).toBe('VERSION_CONFLICT');
      expect(
        (await inTx((tx) => serviceRequestRepository.loadServiceRequest(tx, created.id)))?.state,
      ).toBe('MATCHING');
      const missing = await appRejection(
        inTx((tx) =>
          serviceRequestRepository.saveServiceRequest(tx, {
            id: newId(),
            state: 'MATCHING',
            version: 1,
          }),
        ),
      );
      expect(missing.code).toBe('FULFILLMENT_SERVICE_REQUEST_NOT_FOUND');
    });

    test('state_changed_at moves only when the state does', async () => {
      const created = await inTx((tx) => createServiceRequest(tx));
      await inTx((tx) => tx.query('SELECT pg_sleep(0.05)', []));
      const same = await inTx((tx) =>
        serviceRequestRepository.saveServiceRequest(tx, {
          id: created.id,
          state: 'CREATED',
          version: 1,
        }),
      );
      expect(same.stateChangedAt).toEqual(created.stateChangedAt);
      await inTx((tx) => tx.query('SELECT pg_sleep(0.05)', []));
      const moved = await inTx((tx) =>
        serviceRequestRepository.saveServiceRequest(tx, {
          id: created.id,
          state: 'MATCHING',
          version: 2,
        }),
      );
      expect(moved.stateChangedAt.getTime()).toBeGreaterThan(created.stateChangedAt.getTime());
    });

    test('what the request is about is fixed once it exists, in the database', async () => {
      const created = await inTx((tx) => createServiceRequest(tx));
      for (const [column, value] of [
        ['trade_code', 'OTHER_TRADE'],
        ['postal_code', '77407'],
        ['property_id', newId()],
        ['requester_user_id', newId()],
        ['diagnostic_case_id', newId()],
      ] as const) {
        const error = await rejection(
          inTx((tx) =>
            write(tx, `UPDATE fulfillment.service_requests SET ${column} = $2 WHERE id = $1`, [
              created.id,
              value,
            ]),
          ),
        );
        expect(constraintOf(error), column).toBe('service_requests_identity_fixed');
      }
    });

    test('a state outside the vocabulary is refused before and at the database', async () => {
      const created = await inTx((tx) => createServiceRequest(tx));
      await expect(
        inTx((tx) =>
          serviceRequestRepository.saveServiceRequest(tx, {
            id: created.id,
            state: 'HOLDING' as never,
            version: 1,
          }),
        ),
      ).rejects.toThrow(TypeError);
      const error = await rejection(
        inTx((tx) =>
          write(tx, 'UPDATE fulfillment.service_requests SET state = $2 WHERE id = $1', [
            created.id,
            'HOLDING',
          ]),
        ),
      );
      expect(constraintOf(error)).toBe('service_requests_state_check');
    });
  });

  describe('match candidates (invariants 1 and 4)', () => {
    test('candidates are admitted under the request version, which is bumped; a stale caller is told', async () => {
      const [a, b] = [newId(), newId()] as const;
      const request = await inTx((tx) => createServiceRequest(tx));
      const version = await inTx((tx) =>
        matchCandidateRepository.addCandidates(tx, request.id, request.version, [
          {
            technicianId: a,
            eligibilityResult: 'ELIGIBLE',
            eligibilityEvaluatedAt: evaluatedAt,
            rank: 2,
          },
          {
            technicianId: b,
            eligibilityResult: 'ELIGIBLE',
            eligibilityEvaluatedAt: evaluatedAt,
            rank: 1,
          },
        ]),
      );
      expect(version).toBe(2);
      const listed = await inTx((tx) => matchCandidateRepository.listCandidates(tx, request.id));
      expect(listed.map((c) => [c.technicianId, c.rank, c.eligibilityResult])).toEqual([
        [b, 1, 'ELIGIBLE'],
        [a, 2, 'ELIGIBLE'],
      ]);
      const stale = await appRejection(
        inTx((tx) =>
          matchCandidateRepository.addCandidates(tx, request.id, request.version, [
            {
              technicianId: newId(),
              eligibilityResult: 'ELIGIBLE',
              eligibilityEvaluatedAt: evaluatedAt,
            },
          ]),
        ),
      );
      expect(stale.code).toBe('VERSION_CONFLICT');
      expect(
        await inTx((tx) => matchCandidateRepository.listCandidates(tx, request.id)),
      ).toHaveLength(2);
      const unknown = await appRejection(
        inTx((tx) => matchCandidateRepository.addCandidates(tx, newId(), 1, [])),
      );
      expect(unknown.code).toBe('FULFILLMENT_SERVICE_REQUEST_NOT_FOUND');
    });

    test('a duplicate current admission rolls the whole add back', async () => {
      const technicianId = newId();
      const request = await inTx((tx) => createRequestWithCandidates(tx, [technicianId]));
      const error = await appRejection(
        inTx((tx) =>
          matchCandidateRepository.addCandidates(tx, request.id, request.version, [
            {
              technicianId: newId(),
              eligibilityResult: 'ELIGIBLE',
              eligibilityEvaluatedAt: evaluatedAt,
            },
            { technicianId, eligibilityResult: 'ELIGIBLE', eligibilityEvaluatedAt: evaluatedAt },
          ]),
        ),
      );
      expect(error.code).toBe('FULFILLMENT_WRITE_CONFLICT');
      expect(
        await inTx((tx) => matchCandidateRepository.listCandidates(tx, request.id)),
      ).toHaveLength(1);
      expect(
        (await inTx((tx) => serviceRequestRepository.loadServiceRequest(tx, request.id)))?.version,
      ).toBe(request.version);
    });

    test('the table cannot hold an ineligible technician, or an override without its reference', async () => {
      const request = await inTx((tx) => createServiceRequest(tx));
      const insert = (result: string, override: string | null) =>
        inTx((tx) =>
          write(
            tx,
            `INSERT INTO fulfillment.match_candidates
               (service_request_id, technician_id, eligibility_result, eligibility_evaluated_at, override_id)
             VALUES ($1, $2, $3, $4, $5)`,
            [request.id, newId(), result, evaluatedAt, override],
          ),
        );
      expect(constraintOf(await rejection(insert('INELIGIBLE', null)))).toBe(
        'match_candidates_eligibility_result_check',
      );
      expect(constraintOf(await rejection(insert('OVERRIDDEN', null)))).toBe(
        'match_candidates_override_check',
      );
      expect(constraintOf(await rejection(insert('ELIGIBLE', newId())))).toBe(
        'match_candidates_override_check',
      );
      await insert('OVERRIDDEN', newId());
    });

    test('the repository refuses an override mismatch and a bad rank before any statement', async () => {
      const request = await inTx((tx) => createServiceRequest(tx));
      const add = (candidate: Record<string, unknown>) =>
        inTx((tx) =>
          matchCandidateRepository.addCandidates(tx, request.id, request.version, [
            {
              technicianId: newId(),
              eligibilityResult: 'ELIGIBLE',
              eligibilityEvaluatedAt: evaluatedAt,
              ...candidate,
            },
          ]),
        );
      await expect(add({ overrideId: newId() })).rejects.toThrow(TypeError);
      await expect(add({ eligibilityResult: 'OVERRIDDEN' })).rejects.toThrow(TypeError);
      await expect(add({ eligibilityResult: 'INELIGIBLE' })).rejects.toThrow(TypeError);
      await expect(add({ rank: 0 })).rejects.toThrow(TypeError);
    });

    test('an admission is fixed except for its one withdrawal; DELETE and TRUNCATE are refused', async () => {
      const request = await inTx((tx) => createRequestWithCandidates(tx, [newId()]));
      for (const sql of [
        'UPDATE fulfillment.match_candidates SET rank = 9 WHERE service_request_id = $1',
        "UPDATE fulfillment.match_candidates SET eligibility_result = 'ELIGIBLE' , technician_id = gen_random_uuid() WHERE service_request_id = $1",
      ]) {
        const error = await rejection(inTx((tx) => write(tx, sql, [request.id])));
        expect(constraintOf(error)).toBe('match_candidates_identity_fixed');
      }
      const del = await rejection(
        inTx((tx) =>
          write(tx, 'DELETE FROM fulfillment.match_candidates WHERE service_request_id = $1', [
            request.id,
          ]),
        ),
      );
      expect(constraintOf(del)).toBe('match_candidates_no_delete');
      const truncate = await rejection(
        inTx((tx) => write(tx, 'TRUNCATE fulfillment.match_candidates CASCADE', [])),
      );
      expect(constraintOf(truncate)).toBe('match_candidates_no_delete');
    });

    test('a withdrawal is finite and not before its admission', async () => {
      const technicianId = newId();
      const request = await inTx((tx) => createRequestWithCandidates(tx, [technicianId]));
      const candidate = await inTx((tx) => currentCandidate(tx, request, technicianId));
      for (const value of [new Date(evaluatedAt.getTime() - 1), 'infinity', '-infinity']) {
        const error = await rejection(
          inTx((tx) =>
            write(tx, 'UPDATE fulfillment.match_candidates SET withdrawn_at = $2 WHERE id = $1', [
              candidate.id,
              value,
            ]),
          ),
        );
        expect(constraintOf(error), String(value)).toBe('match_candidates_withdrawn_check');
      }
      await expect(
        inTx((tx) =>
          matchCandidateRepository.withdrawCandidate(
            tx,
            candidate.id,
            new Date(evaluatedAt.getTime() - 1),
          ),
        ),
      ).rejects.toThrow(TypeError);
      await expect(
        inTx((tx) =>
          matchCandidateRepository.withdrawCandidate(tx, candidate.id, new Date(Number.NaN)),
        ),
      ).rejects.toThrow(TypeError);
      // at the admission's own time is allowed
      const ok = await inTx((tx) =>
        matchCandidateRepository.withdrawCandidate(tx, candidate.id, evaluatedAt),
      );
      expect(ok.withdrawnAt).toEqual(evaluatedAt);
    });

    test('a technician has one current admission per request; withdrawal is write-once; re-admission is a new row', async () => {
      const technicianId = newId();
      const request = await inTx((tx) => createRequestWithCandidates(tx, [technicianId]));
      const first = await inTx((tx) => currentCandidate(tx, request, technicianId));
      expect(first.withdrawnAt).toBeNull();
      // a second ACTIVE admission is refused
      const duplicate = await appRejection(
        inTx((tx) =>
          matchCandidateRepository.addCandidates(tx, request.id, request.version, [
            { technicianId, eligibilityResult: 'ELIGIBLE', eligibilityEvaluatedAt: evaluatedAt },
          ]),
        ),
      );
      expect(duplicate.code).toBe('FULFILLMENT_WRITE_CONFLICT');
      expect(constraintOf(duplicate)).toBe('match_candidates_one_active_admission_key');
      const withdrawnAt = new Date(evaluatedAt.getTime() + 1000);
      const withdrawn = await inTx((tx) =>
        matchCandidateRepository.withdrawCandidate(tx, first.id, withdrawnAt),
      );
      expect(withdrawn).toMatchObject({ id: first.id, withdrawnAt });
      // write-once: neither a second withdrawal nor a reversal is allowed
      const again = await appRejection(
        inTx((tx) =>
          matchCandidateRepository.withdrawCandidate(
            tx,
            first.id,
            new Date(withdrawnAt.getTime() + 1),
          ),
        ),
      );
      expect(constraintOf(again)).toBe('match_candidates_withdrawn_fixed');
      const undone = await rejection(
        inTx((tx) =>
          write(tx, 'UPDATE fulfillment.match_candidates SET withdrawn_at = NULL WHERE id = $1', [
            first.id,
          ]),
        ),
      );
      expect(constraintOf(undone)).toBe('match_candidates_withdrawn_fixed');
      const unknown = await appRejection(
        inTx((tx) => matchCandidateRepository.withdrawCandidate(tx, newId(), withdrawnAt)),
      );
      expect(unknown.code).toBe('FULFILLMENT_MATCH_CANDIDATE_NOT_FOUND');
      // re-admission after a withdrawal succeeds, as a new row
      const bumped = await inTx((tx) =>
        // a withdrawal moves the request version too (FIX-FUL-003 F-2), so the read is one ahead
        matchCandidateRepository.addCandidates(tx, request.id, request.version + 1, [
          { technicianId, eligibilityResult: 'ELIGIBLE', eligibilityEvaluatedAt: withdrawnAt },
        ]),
      );
      expect(bumped).toBe(request.version + 2);
      const all = await inTx((tx) => matchCandidateRepository.listCandidates(tx, request.id));
      expect(all).toHaveLength(2);
      expect(all.filter((c) => c.withdrawnAt === null)).toHaveLength(1);
      expect(new Set(all.map((c) => c.id)).size).toBe(2);
      expect(
        (await inTx((tx) => matchCandidateRepository.loadCandidate(tx, first.id)))?.withdrawnAt,
      ).toEqual(withdrawnAt);
      // a late audited override is a new admission and can be recorded
      const withdrawnSecond = await inTx((tx) => currentCandidate(tx, request, technicianId));
      await inTx((tx) => matchCandidateRepository.withdrawCandidate(tx, withdrawnSecond.id, later));
      await inTx((tx) =>
        matchCandidateRepository.addCandidates(tx, request.id, request.version + 3, [
          {
            technicianId,
            eligibilityResult: 'OVERRIDDEN',
            overrideId: newId(),
            eligibilityEvaluatedAt: later,
          },
        ]),
      );
      expect(
        (await inTx((tx) => currentCandidate(tx, request, technicianId))).eligibilityResult,
      ).toBe('OVERRIDDEN');
    });
  });

  describe('the roots keep their history', () => {
    test('DELETE and TRUNCATE are refused on the four aggregate roots', async () => {
      const technicianId = newId();
      const request = await inTx((tx) => createRequestWithCandidates(tx, [technicianId]));
      const offer = await inTx((tx) => createOffer(tx, request, technicianId));
      const assignment = await inTx((tx) => createAssignment(tx, request, technicianId));
      const appointment = await inTx((tx) =>
        appointmentRepository.createAppointment(tx, {
          serviceRequestId: request.id,
          assignmentId: assignment.id,
        }),
      );
      const rows: readonly (readonly [string, string])[] = [
        ['service_requests', request.id],
        ['job_offers', offer.id],
        ['assignments', assignment.id],
        ['appointments', appointment.id],
      ];
      for (const [table, id] of rows) {
        const del = await rejection(
          inTx((tx) => write(tx, `DELETE FROM fulfillment.${table} WHERE id = $1`, [id])),
        );
        expect(constraintOf(del), table).toBe(`${table}_no_delete`);
        const truncate = await rejection(
          inTx((tx) => write(tx, `TRUNCATE fulfillment.${table} CASCADE`, [])),
        );
        expect(constraintOf(truncate), table).toBe(`${table}_no_delete`);
      }
    });
  });

  describe('dispatch attempts and fulfillment decisions', () => {
    test('attempts are numbered from 1; a manual attempt names its person and an automated one does not', async () => {
      const request = await inTx((tx) => createServiceRequest(tx));
      const actor = newId();
      const first = await inTx((tx) =>
        dispatchAttemptRepository.appendAttempt(tx, {
          serviceRequestId: request.id,
          mode: 'AUTOMATED',
          outcomeCode: 'NO_POLICY',
          attemptedAt: evaluatedAt,
        }),
      );
      const second = await inTx((tx) =>
        dispatchAttemptRepository.appendAttempt(tx, {
          serviceRequestId: request.id,
          mode: 'MANUAL',
          outcomeCode: 'PERSON_REVIEWED',
          actorUserId: actor,
          attemptedAt: evaluatedAt,
        }),
      );
      expect([first.attemptNumber, second.attemptNumber]).toEqual([1, 2]);
      expect(second.actorUserId).toBe(actor);
      const listed = await inTx((tx) => dispatchAttemptRepository.listAttempts(tx, request.id));
      expect(listed.map((a) => a.attemptNumber)).toEqual([1, 2]);
      await expect(
        inTx((tx) =>
          dispatchAttemptRepository.appendAttempt(tx, {
            serviceRequestId: request.id,
            mode: 'MANUAL',
            outcomeCode: 'X',
            attemptedAt: evaluatedAt,
          }),
        ),
      ).rejects.toThrow(TypeError);
      const direct = await rejection(
        inTx((tx) =>
          write(
            tx,
            `INSERT INTO fulfillment.dispatch_attempts
               (service_request_id, attempt_number, mode, outcome_code, attempted_at)
             VALUES ($1, 3, 'MANUAL', 'X', now())`,
            [request.id],
          ),
        ),
      );
      expect(constraintOf(direct)).toBe('dispatch_attempts_actor_check');
    });

    test('two concurrent appends never take one number: the loser is a conflict', async () => {
      const request = await inTx((tx) => createServiceRequest(tx));
      const append = () =>
        db().transaction((tx) =>
          dispatchAttemptRepository.appendAttempt(tx, {
            serviceRequestId: request.id,
            mode: 'AUTOMATED',
            outcomeCode: 'RACE',
            attemptedAt: evaluatedAt,
          }),
        );
      const results = await Promise.allSettled([append(), append(), append()]);
      const ok = results.filter((r) => r.status === 'fulfilled');
      expect(ok.length).toBeGreaterThanOrEqual(1);
      for (const result of results) {
        if (result.status === 'rejected') {
          expect((result.reason as { code?: string }).code).toBe('FULFILLMENT_WRITE_CONFLICT');
        }
      }
      const numbers = (
        await inTx((tx) => dispatchAttemptRepository.listAttempts(tx, request.id))
      ).map((a) => a.attemptNumber);
      expect(new Set(numbers).size).toBe(numbers.length);
      expect(numbers).toHaveLength(ok.length);
    });

    test('attempts and decisions are append only', async () => {
      const request = await inTx((tx) => createServiceRequest(tx));
      await inTx((tx) =>
        dispatchAttemptRepository.appendAttempt(tx, {
          serviceRequestId: request.id,
          mode: 'AUTOMATED',
          outcomeCode: 'DONE',
          attemptedAt: evaluatedAt,
        }),
      );
      await inTx((tx) =>
        fulfillmentDecisionRepository.appendDecision(tx, {
          serviceRequestId: request.id,
          decisionCode: 'NO_POLICY',
          reasonCodes: ['NO_ACTIVE_POLICY'],
          evaluatedAt,
        }),
      );
      const refusals: readonly (readonly [string, string])[] = [
        [
          'dispatch_attempts',
          'UPDATE fulfillment.dispatch_attempts SET outcome_code = $2 WHERE service_request_id = $1',
        ],
        [
          'dispatch_attempts',
          'DELETE FROM fulfillment.dispatch_attempts WHERE service_request_id = $1 AND $2::text IS NOT NULL',
        ],
        [
          'fulfillment_decisions',
          'UPDATE fulfillment.fulfillment_decisions SET decision_code = $2 WHERE service_request_id = $1',
        ],
        [
          'fulfillment_decisions',
          'DELETE FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1 AND $2::text IS NOT NULL',
        ],
      ];
      for (const [table, sql] of refusals) {
        const error = await rejection(inTx((tx) => write(tx, sql, [request.id, 'CHANGED'])));
        expect(constraintOf(error), sql).toBe(`${table}_append_only`);
      }
    });

    test('TRUNCATE is refused on attempts and decisions', async () => {
      for (const table of ['dispatch_attempts', 'fulfillment_decisions']) {
        const error = await rejection(
          inTx((tx) => write(tx, `TRUNCATE fulfillment.${table} CASCADE`, [])),
        );
        expect(constraintOf(error), table).toBe(`${table}_append_only`);
      }
    });

    test('every reason code is checked at the database: NULL, empty and comma-bearing elements are refused', async () => {
      const request = await inTx((tx) => createServiceRequest(tx));
      const insert = (codes: string) =>
        rejection(
          inTx((tx) =>
            write(
              tx,
              `INSERT INTO fulfillment.fulfillment_decisions
                 (service_request_id, decision_code, reason_codes, evaluated_at)
               VALUES ($1, 'X', ${codes}, now())`,
              [request.id],
            ),
          ),
        );
      for (const codes of [
        "ARRAY['GOOD', NULL]::text[]",
        'ARRAY[NULL]::text[]',
        "ARRAY['']::text[]",
        "ARRAY['GOOD', '']::text[]",
        "ARRAY['A,B']::text[]",
        "ARRAY['GOOD', 'A,B']::text[]",
        "ARRAY['good']::text[]",
      ]) {
        expect(constraintOf(await insert(codes)), codes).toBe(
          'fulfillment_decisions_reason_codes_check',
        );
      }
    });

    test('a decision keeps its policy name and version together, or neither; codes stay opaque', async () => {
      const request = await inTx((tx) => createServiceRequest(tx));
      const technicianId = newId();
      const decision = await inTx((tx) =>
        fulfillmentDecisionRepository.appendDecision(tx, {
          serviceRequestId: request.id,
          technicianId,
          policyName: 'matching.offer-rules',
          policyVersion: 3,
          decisionCode: 'ADMITTED',
          reasonCodes: ['HARD_ELIGIBILITY_PASSED', 'IN_ZONE'],
          evaluatedAt,
        }),
      );
      expect(decision).toMatchObject({
        policyName: 'matching.offer-rules',
        policyVersion: 3,
        technicianId,
      });
      expect(decision.reasonCodes).toEqual(['HARD_ELIGIBILITY_PASSED', 'IN_ZONE']);
      const none = await inTx((tx) =>
        fulfillmentDecisionRepository.appendDecision(tx, {
          serviceRequestId: request.id,
          decisionCode: 'MANUAL_DISPATCH_REQUIRED',
          reasonCodes: [],
          evaluatedAt,
        }),
      );
      expect(none).toMatchObject({ policyName: null, policyVersion: null, reasonCodes: [] });
      await expect(
        inTx((tx) =>
          fulfillmentDecisionRepository.appendDecision(tx, {
            serviceRequestId: request.id,
            policyName: 'matching.offer-rules',
            decisionCode: 'X',
            reasonCodes: [],
            evaluatedAt,
          }),
        ),
      ).rejects.toThrow(TypeError);
      const direct = await rejection(
        inTx((tx) =>
          write(
            tx,
            `INSERT INTO fulfillment.fulfillment_decisions
               (service_request_id, decision_code, reason_codes, evaluated_at)
             VALUES ($1, 'X', ARRAY['lower case'], now())`,
            [request.id],
          ),
        ),
      );
      expect(constraintOf(direct)).toBe('fulfillment_decisions_reason_codes_check');
      const listed = await inTx((tx) =>
        fulfillmentDecisionRepository.listDecisions(tx, request.id),
      );
      expect(listed).toHaveLength(2);
    });
  });
});
