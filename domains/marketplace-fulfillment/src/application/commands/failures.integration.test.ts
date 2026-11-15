import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { EligibilityFinding } from '../../domain/state-machines/eligibility.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/fulfillment.test-support.js';
import type {
  CandidateAssessment,
  CandidatePoolPort,
  PoolRequest,
} from '../ports/candidate-pool.js';
import { NOW } from './application.test-support.js';
import { SYSTEM_MATCHING } from './part-b.test-support.js';
import { A_END, A_START, createFixtures, fingerprint, proofWorld } from './proving.test-support.js';

/**
 * FIX-FUL-005 (plan D-8, D-9, D-10, D-11): failure, timeout and unknown answers of every dependency,
 * and the retry and duplicate-delivery battery, on a real PostgreSQL. Specification section 17: if
 * automation cannot match safely the request reaches a person and hard eligibility is never relaxed;
 * provider or network ambiguity is never assumed success. A dependency TIMEOUT reaches a command as a
 * rejection (the composed adapters run on the decision pool with its own statement bound; the
 * request deadline of the pipeline is the outer bound): a timeout-shaped rejection is a shape here.
 */
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Shape =
  | 'rejects'
  | 'times out'
  | 'unknown technician'
  | 'finding for another technician'
  | 'finding for another request'
  | 'finding from the future'
  | 'stale finding'
  | 'ineligible'
  | 'undetermined outcome'
  | 'malformed outcome'
  | 'no availability';

const SHAPES: readonly Shape[] = [
  'rejects',
  'times out',
  'unknown technician',
  'finding for another technician',
  'finding for another request',
  'finding from the future',
  'stale finding',
  'ineligible',
  'undetermined outcome',
  'malformed outcome',
  'no availability',
];

/** A source that answers in one wrong or missing way for the one technician under test. */
function poolOf(shape: Shape): CandidatePoolPort {
  const answer = async (
    request: PoolRequest,
    technicianId: string,
  ): Promise<CandidateAssessment | null> => {
    const base: EligibilityFinding = {
      technicianId,
      serviceRequestId: request.serviceRequestId,
      outcome: 'ELIGIBLE',
      blocks: [],
      evaluatedAt: NOW,
    };
    const wide = [
      { startsAt: new Date('2026-11-12T08:00:00Z'), endsAt: new Date('2026-11-12T18:00:00Z') },
    ];
    switch (shape) {
      case 'rejects':
        throw new Error('the eligibility source is down');
      case 'times out':
        await delay(25);
        throw Object.assign(new Error('the eligibility source timed out'), {
          name: 'TimeoutError',
        });
      case 'unknown technician':
        return null;
      case 'finding for another technician':
        return { finding: { ...base, technicianId: randomUUID() }, availability: wide };
      case 'finding for another request':
        return { finding: { ...base, serviceRequestId: randomUUID() }, availability: wide };
      case 'finding from the future':
        return {
          finding: { ...base, evaluatedAt: new Date(NOW.getTime() + 3_600_000) },
          availability: wide,
        };
      case 'stale finding':
        return {
          finding: { ...base, evaluatedAt: new Date(NOW.getTime() - 3_600_000) },
          availability: wide,
        };
      case 'ineligible':
        return {
          finding: { ...base, outcome: 'INELIGIBLE', blocks: ['CREDENTIAL'] },
          availability: wide,
        };
      case 'undetermined outcome':
        return {
          finding: { ...base, outcome: 'UNDETERMINED' },
          availability: wide,
        };
      case 'malformed outcome':
        return {
          finding: { ...base, outcome: 'MAYBE' as unknown as 'ELIGIBLE' },
          availability: wide,
        };
      case 'no availability':
        return { finding: base, availability: [] };
    }
  };
  return {
    assess: async (request) => {
      // the list source names the technician under test; the per-technician finding is the hard filter
      const technicianId = (globalThis as { __ful5Technician?: string }).__ful5Technician ?? '';
      const one = await answer(request, technicianId);
      return one === null ? [] : [one];
    },
    assessOne: (request, technicianId) => answer(request, technicianId),
  };
}

/** The refusals a command that cannot route to a person may end with: closed, retry-aware, never a success. */
const REFUSALS = new Set([
  'FULFILLMENT_ELIGIBILITY_UNDETERMINED',
  'FULFILLMENT_NOT_ELIGIBLE',
  'FULFILLMENT_ELIGIBILITY_STALE',
  'FULFILLMENT_PORT_UNAVAILABLE',
  'FULFILLMENT_POLICY_UNAVAILABLE',
  'FULFILLMENT_APPOINTMENT_WINDOW_INVALID',
]);

describe('FIX-FUL-005: dependency failure, timeout and unknown answers; retries and duplicate delivery', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = proofWorld({ db, bare, readOutbox: readOutboxEvents });
  const { inTx, user } = world;
  const print = fingerprint(db);
  let app = undefined as unknown as ReturnType<typeof world.build>['app'];
  beforeAll(() => {
    app = world.build().app;
  });
  const fx = createFixtures(world, () => app);
  const job = () => SYSTEM_MATCHING();
  const eventCount = async (requestId: string) => (await world.eventsOfRequest(requestId)).length;
  const offersOf = (requestId: string) => world.offersOf(requestId);
  const stateOf = async (requestId: string) => (await world.loadRequest(requestId)).state;
  const candidatesOf = async (requestId: string) =>
    (
      await db().transaction((tx) =>
        tx.query<{ technician_id: string; withdrawn_at: Date | null }>(
          'SELECT technician_id, withdrawn_at FROM fulfillment.match_candidates WHERE service_request_id = $1',
          [requestId],
        ),
      )
    ).rows;

  describe('the candidate pool, by shape, on every command that asks it', () => {
    for (const shape of SHAPES) {
      test(`${shape}: matching and offering end in manual dispatch with no offer; acceptance, dispatch and scheduling refuse and write nothing`, async () => {
        const wrong = world.build({ pool: poolOf(shape) }).app;

        // GenerateMatchCandidates: the unknown or wrong answer is never a candidate. (The LIST source
        // names the technicians, each finding naming its own, so "a finding for another technician"
        // is meaningful only for the per-technician reads below.)
        const matching = await fx.matching();
        (globalThis as { __ful5Technician?: string }).__ful5Technician =
          matching.offeredTech.technicianId;
        if (shape !== 'finding for another technician') {
          await inTx((tx) =>
            wrong.commands.generateMatchCandidates(tx, {
              actor: job(),
              operationId: randomUUID(),
              requestId: matching.requestId,
            }),
          );
          expect(await stateOf(matching.requestId)).toBe('MANUAL_DISPATCH');
          expect(
            (await candidatesOf(matching.requestId)).filter((c) => c.withdrawn_at === null),
          ).toEqual([]);
          expect(await offersOf(matching.requestId)).toEqual([]);
        }
        // availability is the adapter's AVAILABILITY block inside the finding and the window check of
        // scheduling; an eligible finding with no windows is not an unknown answer to offer, accept or assign
        const findingOnly = shape !== 'no availability';

        if (findingOnly) {
          // OfferJob: an admitted technician whose fresh finding is wrong is skipped, then a person is asked
          const offer = await fx.offering(false);
          await inTx((tx) =>
            wrong.commands.offerJob(tx, {
              actor: job(),
              operationId: randomUUID(),
              requestId: offer.requestId,
            }),
          );
          expect(await stateOf(offer.requestId)).toBe('MANUAL_DISPATCH');
          expect(await offersOf(offer.requestId)).toEqual([]);

          // AcceptJobOffer: nothing proceeds
          const open = await fx.offering();
          const acceptBefore = await print(open.requestId);
          const accept = await appRejection(
            inTx((tx) =>
              wrong.commands.acceptJobOffer(tx, {
                actor: user(open.offeredTech.userId),
                operationId: randomUUID(),
                offerId: open.offerId ?? '',
              }),
            ),
          ).catch((error: unknown) => error);
          expectRefused(accept);
          expect(await print(open.requestId)).toBe(acceptBefore);
          expect(await stateOf(open.requestId)).toBe('OFFERING');

          // AssignTechnician (manual dispatch): the same eligibility check, the same refusal
          const manual = await fx.manual();
          const assignBefore = await print(manual.requestId);
          const assign = await appRejection(
            inTx((tx) =>
              wrong.commands.assignTechnician(tx, {
                actor: user(randomUUID()),
                operationId: randomUUID(),
                requestId: manual.requestId,
                assigneeTechnicianId: manual.offeredTech.technicianId,
              }),
            ),
          ).catch((error: unknown) => error);
          expectRefused(assign);
          expect(await print(manual.requestId)).toBe(assignBefore);
        }

        // ScheduleAppointment re-asks eligibility for a NEW visit
        const assigned = await fx.assigned();
        const scheduleBefore = await print(assigned.requestId);
        const schedule = await appRejection(
          inTx((tx) =>
            wrong.commands.scheduleAppointment(tx, {
              actor: user(assigned.offeredTech.userId),
              operationId: randomUUID(),
              requestId: assigned.requestId,
              windowStartsAt: A_START,
              windowEndsAt: A_END,
            }),
          ),
        ).catch((error: unknown) => error);
        expectRefused(schedule);
        expect(await print(assigned.requestId)).toBe(scheduleBefore);
      });
    }

    function expectRefused(error: unknown) {
      // a closed refusal (an AppError code), never a success and never a bare crash that leaks a source message
      const code = (error as { code?: unknown }).code;
      expect(typeof code === 'string' && REFUSALS.has(code)).toBe(true);
    }
  });

  describe('the technician identity port', () => {
    test('an unreadable identity source refuses every technician command and the self-dispatch guard, and writes nothing', async () => {
      const offered = await fx.offering();
      const scheduled = await fx.scheduled();
      const manual = await fx.manual();
      const before = [
        await print(offered.requestId),
        await print(scheduled.requestId),
        await print(manual.requestId),
      ];
      world.hooks.identity = () => Promise.reject(new Error('identity source down'));
      world.hooks.owner = () => Promise.reject(new Error('identity source down'));
      try {
        const attempts: Promise<unknown>[] = [
          inTx((tx) =>
            app.commands.acceptJobOffer(tx, {
              actor: user(offered.offeredTech.userId),
              operationId: randomUUID(),
              offerId: offered.offerId ?? '',
            }),
          ),
          inTx((tx) =>
            app.commands.declineJobOffer(tx, {
              actor: user(offered.offeredTech.userId),
              operationId: randomUUID(),
              offerId: offered.offerId ?? '',
            }),
          ),
          inTx((tx) =>
            app.commands.markTechnicianEnRoute(tx, {
              actor: user(scheduled.offeredTech.userId),
              operationId: randomUUID(),
              appointmentId: scheduled.appointmentId ?? '',
            }),
          ),
          inTx((tx) =>
            app.commands.assignTechnician(tx, {
              actor: user(randomUUID()),
              operationId: randomUUID(),
              requestId: manual.requestId,
              assigneeTechnicianId: manual.offeredTech.technicianId,
            }),
          ),
        ];
        const settled = await Promise.allSettled(attempts);
        for (const outcome of settled) {
          expect(outcome.status).toBe('rejected');
          expect((outcome as PromiseRejectedResult).reason).toMatchObject({
            code: 'FULFILLMENT_PORT_UNAVAILABLE',
          });
        }
      } finally {
        world.hooks.identity = undefined;
        world.hooks.owner = undefined;
      }
      expect([
        await print(offered.requestId),
        await print(scheduled.requestId),
        await print(manual.requestId),
      ]).toEqual(before);
    });
  });

  describe('H-3 and H-4: the person is told, and a contractor block is caught at offer time', () => {
    test('automation that cannot match leaves a request a person can list, with a closed reason, and the script path is the only way forward', async () => {
      const matching = await fx.matching();
      const broken = world.build({ pool: poolOf('rejects') }).app;
      await inTx((tx) =>
        broken.commands.generateMatchCandidates(tx, {
          actor: job(),
          operationId: randomUUID(),
          requestId: matching.requestId,
        }),
      );
      const listed = (await app.queries.listOpenDispatchExceptions()).find(
        (e) => e.service_request_id === matching.requestId,
      );
      expect(listed).toMatchObject({ state: 'MANUAL_DISPATCH' });
      expect(JSON.stringify(listed)).toMatch(
        /ELIGIBILITY_UNDETERMINED|NO_ELIGIBLE_CANDIDATE|POLICY_UNAVAILABLE/,
      );
      // the script steps now: the same eligibility check applies (the source is still down) and nobody is silently assigned
      const before = await print(matching.requestId);
      await appRejection(
        inTx((tx) =>
          broken.commands.assignTechnician(tx, {
            actor: user(randomUUID()),
            operationId: randomUUID(),
            requestId: matching.requestId,
            assigneeTechnicianId: matching.offeredTech.technicianId,
          }),
        ),
      );
      expect(await print(matching.requestId)).toBe(before);
      expect(await stateOf(matching.requestId)).toBe('MANUAL_DISPATCH');
    });

    test('a contractor-wide block is not expanded to technicians by the consumer; the offer-time assessment refuses that technician (hand-off H-4)', async () => {
      const ctx = await fx.offering(false);
      world.findingOverride.set(ctx.offeredTech.technicianId, (request) => ({
        technicianId: ctx.offeredTech.technicianId,
        serviceRequestId: request.serviceRequestId,
        outcome: 'INELIGIBLE',
        blocks: ['POLICY'],
        evaluatedAt: NOW,
      }));
      await inTx((tx) =>
        app.commands.offerJob(tx, {
          actor: job(),
          operationId: randomUUID(),
          requestId: ctx.requestId,
        }),
      );
      expect(await offersOf(ctx.requestId)).toEqual([]);
      expect(await stateOf(ctx.requestId)).toBe('MANUAL_DISPATCH');
      // and an open offer made before the block is refused at acceptance
      const open = await fx.offering();
      world.findingOverride.set(open.offeredTech.technicianId, (request) => ({
        technicianId: open.offeredTech.technicianId,
        serviceRequestId: request.serviceRequestId,
        outcome: 'INELIGIBLE',
        blocks: ['POLICY'],
        evaluatedAt: NOW,
      }));
      const before = await print(open.requestId);
      expect(
        (
          await appRejection(
            inTx((tx) =>
              app.commands.acceptJobOffer(tx, {
                actor: user(open.offeredTech.userId),
                operationId: randomUUID(),
                offerId: open.offerId ?? '',
              }),
            ),
          )
        ).code,
      ).toBe('FULFILLMENT_NOT_ELIGIBLE');
      expect(await print(open.requestId)).toBe(before);
    });
  });

  describe('retries and duplicate delivery', () => {
    interface Cell {
      readonly name: string;
      readonly make: () => ReturnType<typeof fx.offering>;
      readonly run: (
        ctx: Awaited<ReturnType<typeof fx.offering>>,
        operationId: string,
      ) => Promise<{ outcome: string }>;
    }
    const cells: readonly Cell[] = [
      {
        name: 'startMatching',
        make: fx.created,
        run: (c, operationId) =>
          inTx((tx) =>
            app.commands.startMatching(tx, { actor: job(), operationId, requestId: c.requestId }),
          ),
      },
      {
        name: 'generateMatchCandidates',
        make: fx.matching,
        run: (c, operationId) =>
          inTx((tx) =>
            app.commands.generateMatchCandidates(tx, {
              actor: job(),
              operationId,
              requestId: c.requestId,
            }),
          ),
      },
      {
        name: 'offerJob',
        make: () => fx.offering(false),
        run: (c, operationId) =>
          inTx((tx) =>
            app.commands.offerJob(tx, { actor: job(), operationId, requestId: c.requestId }),
          ),
      },
      {
        name: 'escalateManualDispatch',
        make: fx.offering,
        run: (c, operationId) =>
          inTx((tx) =>
            app.commands.escalateManualDispatch(tx, {
              actor: job(),
              operationId,
              requestId: c.requestId,
              reasonCode: 'TEST_ESCALATION',
            }),
          ),
      },
      {
        name: 'cancelServiceRequest',
        make: fx.created,
        run: (c, operationId) =>
          inTx((tx) =>
            app.commands.cancelServiceRequest(tx, {
              actor: user(c.requester),
              operationId,
              requestId: c.requestId,
              reasonCode: 'NO_LONGER_NEEDED',
            }),
          ),
      },
      {
        name: 'acceptJobOffer',
        make: fx.offering,
        run: (c, operationId) =>
          inTx((tx) =>
            app.commands.acceptJobOffer(tx, {
              actor: user(c.offeredTech.userId),
              operationId,
              offerId: c.offerId ?? '',
            }),
          ),
      },
      {
        name: 'declineJobOffer',
        make: fx.offering,
        run: (c, operationId) =>
          inTx((tx) =>
            app.commands.declineJobOffer(tx, {
              actor: user(c.offeredTech.userId),
              operationId,
              offerId: c.offerId ?? '',
            }),
          ),
      },
      {
        name: 'assignTechnician',
        make: fx.manual,
        run: (c, operationId) =>
          inTx((tx) =>
            app.commands.assignTechnician(tx, {
              actor: user(randomUUID()),
              operationId,
              requestId: c.requestId,
              assigneeTechnicianId: c.offeredTech.technicianId,
            }),
          ),
      },
      {
        name: 'scheduleAppointment',
        make: fx.assigned,
        run: (c, operationId) =>
          inTx((tx) =>
            app.commands.scheduleAppointment(tx, {
              actor: user(c.offeredTech.userId),
              operationId,
              requestId: c.requestId,
              windowStartsAt: A_START,
              windowEndsAt: A_END,
            }),
          ),
      },
      {
        name: 'cancelAppointment',
        make: fx.scheduled,
        run: (c, operationId) =>
          inTx((tx) =>
            app.commands.cancelAppointment(tx, {
              actor: user(c.offeredTech.userId),
              operationId,
              appointmentId: c.appointmentId ?? '',
              side: 'TECHNICIAN',
              reasonCode: 'OTHER',
            }),
          ),
      },
      {
        name: 'markTechnicianEnRoute',
        make: fx.scheduled,
        run: (c, operationId) =>
          inTx((tx) =>
            app.commands.markTechnicianEnRoute(tx, {
              actor: user(c.offeredTech.userId),
              operationId,
              appointmentId: c.appointmentId ?? '',
            }),
          ),
      },
    ];

    for (const cell of cells) {
      test(`${cell.name}: a replay of the same operation changes nothing, appends no event and answers "unchanged"`, async () => {
        const ctx = await cell.make();
        const operationId = randomUUID();
        const first = await cell.run(ctx, operationId);
        expect(first.outcome).not.toBe('unchanged');
        const state = await print(ctx.requestId);
        const events = await eventCount(ctx.requestId);
        const replay = await cell.run(ctx, operationId);
        expect(replay.outcome).toBe('unchanged');
        expect(await print(ctx.requestId)).toBe(state);
        expect(await eventCount(ctx.requestId)).toBe(events);
      });
    }

    test('the same operation id for a different command is refused and writes nothing', async () => {
      const ctx = await fx.created();
      const operationId = randomUUID();
      await inTx((tx) =>
        app.commands.startMatching(tx, { actor: job(), operationId, requestId: ctx.requestId }),
      );
      const before = await print(ctx.requestId);
      expect(
        (
          await appRejection(
            inTx((tx) =>
              app.commands.escalateManualDispatch(tx, {
                actor: job(),
                operationId,
                requestId: ctx.requestId,
                reasonCode: 'TEST_ESCALATION',
              }),
            ),
          )
        ).code,
      ).toBe('FULFILLMENT_IDEMPOTENCY_MISMATCH');
      expect(await print(ctx.requestId)).toBe(before);
    });

    test('a refused attempt leaves no claim: the same operation id succeeds once the dependency recovers', async () => {
      const ctx = await fx.offering();
      const operationId = randomUUID();
      world.findingOverride.set(ctx.offeredTech.technicianId, () => new Error('source down'));
      const run = () =>
        inTx((tx) =>
          app.commands.acceptJobOffer(tx, {
            actor: user(ctx.offeredTech.userId),
            operationId,
            offerId: ctx.offerId ?? '',
          }),
        );
      await appRejection(run());
      expect(await stateOf(ctx.requestId)).toBe('OFFERING');
      world.findingOverride.delete(ctx.offeredTech.technicianId);
      expect((await run()).outcome).toBe('changed');
      expect(await stateOf(ctx.requestId)).toBe('ASSIGNED');
    });

    test('six simultaneous deliveries of one acceptance produce exactly one assignment and one assignment event', async () => {
      const ctx = await fx.offering();
      const operationId = randomUUID();
      const results = await Promise.allSettled(
        Array.from({ length: 6 }, () =>
          inTx((tx) =>
            app.commands.acceptJobOffer(tx, {
              actor: user(ctx.offeredTech.userId),
              operationId,
              offerId: ctx.offerId ?? '',
            }),
          ),
        ),
      );
      expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
      for (const r of results) {
        if (r.status === 'rejected') {
          // a loser is a retryable conflict, never an error that hides a second write
          expect([
            'VERSION_CONFLICT',
            'FULFILLMENT_WRITE_CONFLICT',
            'DATABASE_SERIALIZATION_FAILURE',
            'FULFILLMENT_INVALID_STATE_TRANSITION',
          ]).toContain((r.reason as { code?: string }).code);
        }
      }
      const assignments = await db().transaction((tx) =>
        tx.query<{ n: string }>(
          'SELECT count(*) AS n FROM fulfillment.assignments WHERE service_request_id = $1 AND ended_at IS NULL',
          [ctx.requestId],
        ),
      );
      expect(Number(assignments.rows[0]?.n)).toBe(1);
      const events = (await world.eventsOfRequest(ctx.requestId)).filter((e) =>
        e.event_type.endsWith('technician_assigned'),
      );
      expect(events).toHaveLength(1);
    });

    test('six simultaneous deliveries of one OfferJob leave one open offer and one attempt', async () => {
      const ctx = await fx.offering(false);
      const operationId = randomUUID();
      await Promise.allSettled(
        Array.from({ length: 6 }, () =>
          inTx((tx) =>
            app.commands.offerJob(tx, { actor: job(), operationId, requestId: ctx.requestId }),
          ),
        ),
      );
      expect(
        (await offersOf(ctx.requestId)).filter(
          (o) => o.state === 'OFFERED' || o.state === 'CREATED',
        ),
      ).toHaveLength(1);
      const attempts = await db().transaction((tx) =>
        tx.query<{ n: string }>(
          "SELECT count(*) AS n FROM fulfillment.dispatch_attempts WHERE service_request_id = $1 AND outcome_code = 'OFFER_SENT'",
          [ctx.requestId],
        ),
      );
      expect(Number(attempts.rows[0]?.n)).toBeLessThanOrEqual(1);
    });
  });
});
