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
import { NO_WORK, NOW } from './application.test-support.js';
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

describe('FIX-FUL-005: dependency failure, timeout and unknown answers; retries and duplicate delivery', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = proofWorld({ db, bare, readOutbox: readOutboxEvents });
  const { inTx, user } = world;
  const print = fingerprint(db, readOutboxEvents);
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

  /** The closed reason a request was sent to a person with (the latest MANUAL_DISPATCH decision). */
  const manualReason = async (requestId: string): Promise<string | undefined> =>
    (
      await db().transaction((tx) =>
        tx.query<{ reason_codes: string[] }>(
          "SELECT reason_codes FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1 AND decision_code = 'MANUAL_DISPATCH' ORDER BY evaluated_at DESC, created_at DESC LIMIT 1",
          [requestId],
        ),
      )
    ).rows[0]?.reason_codes[0];

  /**
   * What each shape must end in, per command it genuinely reaches (plan D-8): the matching and offering
   * paths commit manual dispatch with the closed reason; the refusing commands answer one code. An
   * entry that is absent means the shape does not reach that command: "finding for another
   * technician" is meaningful only for the per-technician reads (the LIST source names the technicians,
   * each finding naming its own); "no availability" is an eligible finding, so only the window check of
   * scheduling can refuse it.
   */
  const UNDETERMINED = 'FULFILLMENT_ELIGIBILITY_UNDETERMINED';
  const EXPECT: Record<
    Shape,
    {
      generate?: string;
      offer?: string;
      accept?: string;
      assign?: string;
      schedule?: string;
    }
  > = {
    rejects: {
      generate: 'ELIGIBILITY_UNDETERMINED',
      offer: 'ELIGIBILITY_UNDETERMINED',
      accept: UNDETERMINED,
      assign: UNDETERMINED,
      schedule: UNDETERMINED,
    },
    'times out': {
      generate: 'ELIGIBILITY_UNDETERMINED',
      offer: 'ELIGIBILITY_UNDETERMINED',
      accept: UNDETERMINED,
      assign: UNDETERMINED,
      schedule: UNDETERMINED,
    },
    'unknown technician': {
      generate: 'NO_ELIGIBLE_CANDIDATE',
      offer: 'NO_ELIGIBLE_CANDIDATE',
      accept: UNDETERMINED,
      assign: UNDETERMINED,
      schedule: UNDETERMINED,
    },
    'finding for another technician': {
      offer: 'NO_ELIGIBLE_CANDIDATE',
      accept: UNDETERMINED,
      assign: UNDETERMINED,
      schedule: UNDETERMINED,
    },
    'finding for another request': {
      generate: 'NO_ELIGIBLE_CANDIDATE',
      offer: 'NO_ELIGIBLE_CANDIDATE',
      accept: UNDETERMINED,
      assign: UNDETERMINED,
      schedule: UNDETERMINED,
    },
    'finding from the future': {
      generate: 'NO_ELIGIBLE_CANDIDATE',
      offer: 'NO_ELIGIBLE_CANDIDATE',
      accept: UNDETERMINED,
      assign: UNDETERMINED,
      schedule: UNDETERMINED,
    },
    'stale finding': {
      generate: 'ELIGIBILITY_STALE',
      offer: 'ELIGIBILITY_STALE',
      accept: 'FULFILLMENT_ELIGIBILITY_STALE',
      assign: 'FULFILLMENT_ELIGIBILITY_STALE',
      schedule: 'FULFILLMENT_ELIGIBILITY_STALE',
    },
    ineligible: {
      generate: 'NO_ELIGIBLE_CANDIDATE',
      offer: 'NO_ELIGIBLE_CANDIDATE',
      accept: 'FULFILLMENT_NOT_ELIGIBLE',
      assign: 'FULFILLMENT_NOT_ELIGIBLE',
      schedule: 'FULFILLMENT_NOT_ELIGIBLE',
    },
    'undetermined outcome': {
      generate: 'NO_ELIGIBLE_CANDIDATE',
      offer: 'NO_ELIGIBLE_CANDIDATE',
      accept: UNDETERMINED,
      assign: UNDETERMINED,
      schedule: UNDETERMINED,
    },
    'malformed outcome': {
      generate: 'NO_ELIGIBLE_CANDIDATE',
      offer: 'NO_ELIGIBLE_CANDIDATE',
      accept: UNDETERMINED,
      assign: UNDETERMINED,
      schedule: UNDETERMINED,
    },
    'no availability': {
      generate: 'NO_ELIGIBLE_CANDIDATE',
      schedule: 'FULFILLMENT_APPOINTMENT_WINDOW_INVALID',
    },
  };

  describe('the candidate pool, by shape, on every command that asks it', () => {
    for (const shape of SHAPES) {
      test(`${shape}: each command it reaches ends in its own closed outcome and writes nothing it must not`, async () => {
        const wrong = world.build({ pool: poolOf(shape) }).app;
        const want = EXPECT[shape];
        const mismatches: string[] = [];
        const check = (label: string, got: string | undefined, wanted: string | undefined) => {
          if (got !== wanted)
            mismatches.push(`${shape} ${label}: ${String(got)} (wanted ${String(wanted)})`);
        };
        const refusal = async (promise: Promise<unknown>) => {
          const error = (await promise.then(
            () => undefined,
            (e: unknown) => e,
          )) as { code?: string; details?: unknown } | undefined;
          return error;
        };

        // GenerateMatchCandidates: the unknown or wrong answer is never a candidate
        const matching = await fx.matching();
        (globalThis as { __ful5Technician?: string }).__ful5Technician =
          matching.offeredTech.technicianId;
        if (want.generate !== undefined) {
          await inTx((tx) =>
            wrong.commands.generateMatchCandidates(tx, {
              actor: job(),
              operationId: randomUUID(),
              requestId: matching.requestId,
            }),
          );
          check('generate state', await stateOf(matching.requestId), 'MANUAL_DISPATCH');
          check('generate reason', await manualReason(matching.requestId), want.generate);
          check(
            'generate admitted',
            String(
              (await candidatesOf(matching.requestId)).filter((c) => c.withdrawn_at === null)
                .length,
            ),
            '0',
          );
          check('generate offers', String((await offersOf(matching.requestId)).length), '0');
        }

        if (want.offer !== undefined) {
          const offer = await fx.offering(false);
          await inTx((tx) =>
            wrong.commands.offerJob(tx, {
              actor: job(),
              operationId: randomUUID(),
              requestId: offer.requestId,
            }),
          );
          check('offer state', await stateOf(offer.requestId), 'MANUAL_DISPATCH');
          check('offer reason', await manualReason(offer.requestId), want.offer);
          check('offer offers', String((await offersOf(offer.requestId)).length), '0');
        }

        if (want.accept !== undefined) {
          const open = await fx.offering();
          const before = await print(open.requestId);
          const error = await refusal(
            inTx((tx) =>
              wrong.commands.acceptJobOffer(tx, {
                actor: user(open.offeredTech.userId),
                operationId: randomUUID(),
                offerId: open.offerId ?? '',
              }),
            ),
          );
          check('accept code', error?.code, want.accept);
          if (shape === 'ineligible')
            check(
              'accept blocks',
              JSON.stringify(error?.details).includes('CREDENTIAL') ? 'CREDENTIAL' : 'none',
              'CREDENTIAL',
            );
          check(
            'accept written',
            (await print(open.requestId)) === before ? 'nothing' : 'something',
            'nothing',
          );
          check('accept state', await stateOf(open.requestId), 'OFFERING');
        }

        if (want.assign !== undefined) {
          const manual = await fx.manual();
          const before = await print(manual.requestId);
          const error = await refusal(
            inTx((tx) =>
              wrong.commands.assignTechnician(tx, {
                actor: user(randomUUID()),
                operationId: randomUUID(),
                requestId: manual.requestId,
                assigneeTechnicianId: manual.offeredTech.technicianId,
              }),
            ),
          );
          check('assign code', error?.code, want.assign);
          check(
            'assign written',
            (await print(manual.requestId)) === before ? 'nothing' : 'something',
            'nothing',
          );
        }

        if (want.schedule !== undefined) {
          const assigned = await fx.assigned();
          const before = await print(assigned.requestId);
          const error = await refusal(
            inTx((tx) =>
              wrong.commands.scheduleAppointment(tx, {
                actor: user(assigned.offeredTech.userId),
                operationId: randomUUID(),
                requestId: assigned.requestId,
                windowStartsAt: A_START,
                windowEndsAt: A_END,
              }),
            ),
          );
          check('schedule code', error?.code, want.schedule);
          check(
            'schedule written',
            (await print(assigned.requestId)) === before ? 'nothing' : 'something',
            'nothing',
          );
        }
        expect(mismatches).toEqual([]);
      });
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
              reasonCode: 'NO_ELIGIBLE_TECHNICIAN',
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
              readWork: NO_WORK,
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
                reasonCode: 'NO_ELIGIBLE_TECHNICIAN',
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
          "SELECT count(*) AS n FROM fulfillment.dispatch_attempts WHERE service_request_id = $1 AND outcome_code = 'OFFERED'",
          [ctx.requestId],
        ),
      );
      expect(Number(attempts.rows[0]?.n)).toBe(1);
    });
  });
});
