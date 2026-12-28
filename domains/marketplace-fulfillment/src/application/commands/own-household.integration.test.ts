import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { useTestDatabase } from '../../infrastructure/repositories/fulfillment.test-support.js';
import type { EligibilitySourcesPort } from '../ports/eligibility-sources.js';
import { createCandidatePool } from './candidate-assembly.js';
import { SYSTEM_MATCHING, WIDE } from './part-b.test-support.js';
import { A_END, A_START, createFixtures, fingerprint, proofWorld } from './proving.test-support.js';

/**
 * Nobody works on a job of their own household (the rule of OD-SVC-003-04), on PostgreSQL through the
 * real commands and the one eligibility assembly; the providers' answers are scripted. A technician who
 * asked for the job, or who may access its home, is no candidate, gets no offer, cannot be assigned by
 * staff and cannot accept. When that cannot be read nothing goes through and a live offer stays. The
 * technician is never told why it is theirs.
 */
const TRADE = '00000000-0000-4000-8000-0000000000d1';
const SKILL = '00000000-0000-4000-8000-0000000000d2';

describe('a job of the technician’s own household', { timeout: 120_000 }, () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = proofWorld({ db, bare, readOutbox: readOutboxEvents });
  const { inTx, user } = world;
  const print = fingerprint(db, readOutboxEvents);

  /** What the providers answer: the homes a user may access, and whether they can be read at all. */
  const homes = new Map<string, string[]>();
  let failing: 'user' | 'homes' | undefined;
  let listed: string[] = [];
  const sources: EligibilitySourcesPort = {
    tradeCandidates: () =>
      Promise.resolve({ tradeId: TRADE, skillIds: [SKILL], technicianIds: listed }),
    technicianFacts: (technicianId) =>
      Promise.resolve({
        technicianId,
        contractorId: randomUUID(),
        skillIds: [SKILL],
        availability: WIDE,
        coverage: 'POSTAL_CODE',
      }),
    requirementSet: () =>
      Promise.resolve({ requiredCredentialCodes: [], requiredSkillIds: [] } as never),
    blockState: () => Promise.resolve('CLEAR'),
    regionKnown: () => Promise.resolve(true),
    userOfTechnician: (technicianId) =>
      failing === 'user'
        ? Promise.reject(new Error('source down'))
        : Promise.resolve(world.userOfTech.get(technicianId) ?? null),
    propertyIdsOfUser: (userId) =>
      failing === 'homes'
        ? Promise.reject(new Error('source down'))
        : Promise.resolve(homes.get(userId) ?? []),
    evaluate: () => Promise.resolve({ eligible: true, reasons: [] }),
  };
  const pool = createCandidatePool(sources, { clock: () => world.now, listLimit: 10 });
  const app = () => world.build({ pool }).app;
  const fixtures = createFixtures(world, app);

  beforeEach(() => {
    homes.clear();
    failing = undefined;
    listed = [];
    world.resetClock();
  });

  const command = (requestId: string) => ({ operationId: randomUUID(), requestId });
  const generate = (requestId: string, job = false) =>
    inTx((tx) =>
      app().commands.generateMatchCandidates(tx, {
        actor: job ? SYSTEM_MATCHING() : user(randomUUID()),
        ...command(requestId),
        ...(job ? { retryUnavailable: true } : {}),
      }),
    );
  const offer = (requestId: string, job = false) =>
    inTx((tx) =>
      app().commands.offerJob(tx, {
        actor: job ? SYSTEM_MATCHING() : user(randomUUID()),
        ...command(requestId),
        ...(job ? { retryUnavailable: true } : {}),
      }),
    );
  const assign = (requestId: string, assigneeTechnicianId: string) =>
    inTx((tx) =>
      app().commands.assignTechnician(tx, {
        actor: user(randomUUID()),
        ...command(requestId),
        assigneeTechnicianId,
      }),
    );
  const accept = (userId: string, offerId: string) =>
    inTx((tx) =>
      app().commands.acceptJobOffer(tx, {
        actor: user(userId),
        operationId: randomUUID(),
        offerId,
      }),
    );
  const refusal = async (work: Promise<unknown>) => {
    try {
      await work;
    } catch (error) {
      if (isAppError(error)) return { code: error.code, details: error.details };
      throw error;
    }
    return 'not refused';
  };
  const homeOf = async (requestId: string) => (await world.loadRequest(requestId)).propertyId;
  const candidatesOf = async (requestId: string): Promise<string[]> =>
    (
      await db().transaction((tx) =>
        tx.query<{ technician_id: string }>(
          'SELECT technician_id FROM fulfillment.match_candidates WHERE service_request_id = $1',
          [requestId],
        ),
      )
    ).rows.map((r) => r.technician_id);
  const refusedInLog = async (requestId: string) =>
    (
      await db().transaction((tx) =>
        tx.query<{ technician_id: string; reason_codes: string[] }>(
          "SELECT technician_id, reason_codes FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1 AND decision_code = 'CANDIDATE_REFUSED'",
          [requestId],
        ),
      )
    ).rows;

  /** How a technician is a party to a job: they asked for it, or its home is one of theirs. */
  const PARTIES = [
    {
      party: 'who asked for it',
      join: (requestId: string, technicianId: string) =>
        inTx(async (tx) => {
          const { rows } = await tx.query<{ requester_user_id: string }>(
            'SELECT requester_user_id FROM fulfillment.service_requests WHERE id = $1',
            [requestId],
          );
          world.userOfTech.set(technicianId, rows[0]?.requester_user_id ?? '');
          world.techOfUser.set(rows[0]?.requester_user_id ?? '', [technicianId]);
        }),
    },
    {
      party: 'of its household',
      join: async (requestId: string, technicianId: string) => {
        homes.set(world.userOfTech.get(technicianId) ?? '', [
          randomUUID(),
          await homeOf(requestId),
        ]);
      },
    },
  ] as const;

  describe.each(PARTIES)('a technician $party', ({ join }) => {
    test('is passed over: another technician is the candidate, and the log says why', async () => {
      const { requestId, offeredTech, otherTech } = await fixtures.matching();
      await join(requestId, offeredTech.technicianId);
      listed = [offeredTech.technicianId, otherTech.technicianId];
      expect((await generate(requestId)).data).toMatchObject({ routedTo: 'OFFERING', admitted: 1 });
      expect(await candidatesOf(requestId)).toEqual([otherTech.technicianId]);
      expect(await refusedInLog(requestId)).toEqual([
        { technician_id: offeredTech.technicianId, reason_codes: ['OWN_HOUSEHOLD'] },
      ]);
    });

    test('is the only one: the request goes to a person', async () => {
      const { requestId, offeredTech } = await fixtures.matching();
      await join(requestId, offeredTech.technicianId);
      listed = [offeredTech.technicianId];
      expect((await generate(requestId, true)).data).toMatchObject({
        routedTo: 'MANUAL_DISPATCH',
        reason: 'NO_ELIGIBLE_CANDIDATE',
      });
    });

    test('and was admitted before that: gets no offer, the next one does', async () => {
      const a = world.technician();
      const b = world.technician();
      const { requestId } = await world.seedOffering([a.technicianId, b.technicianId], {
        offers: false,
      });
      await join(requestId, a.technicianId);
      await offer(requestId);
      expect((await world.offersOf(requestId)).map((o) => [o.technicianId, o.state])).toEqual([
        [b.technicianId, 'OFFERED'],
      ]);
    });

    test('cannot be assigned by staff: refused with the reason, nothing is written', async () => {
      const { requestId, otherTech } = await fixtures.manual();
      await join(requestId, otherTech.technicianId);
      const before = await print(requestId);
      expect(await refusal(assign(requestId, otherTech.technicianId))).toEqual({
        code: 'FULFILLMENT_NOT_ELIGIBLE',
        details: { reason_codes: ['OWN_HOUSEHOLD'] },
      });
      expect(await print(requestId)).toBe(before);
    });

    test('cannot accept an offer made before that, is not told why, and the offer stays', async () => {
      const { requestId, offeredTech, offerId } = await fixtures.offering();
      await join(requestId, offeredTech.technicianId);
      const userId = world.userOfTech.get(offeredTech.technicianId) ?? '';
      const before = await print(requestId);
      expect(await refusal(accept(userId, offerId ?? ''))).toEqual({
        code: 'FULFILLMENT_NOT_ELIGIBLE',
        details: { reason_codes: ['POLICY'] },
      });
      expect(await print(requestId)).toBe(before);
    });

    test('cannot plan a new visit for a job they already hold, and is not told why', async () => {
      const { requestId, offeredTech } = await fixtures.assigned();
      await join(requestId, offeredTech.technicianId);
      const before = await print(requestId);
      expect(
        await refusal(
          inTx((tx) =>
            app().commands.scheduleAppointment(tx, {
              actor: user(world.userOfTech.get(offeredTech.technicianId) ?? ''),
              ...command(requestId),
              windowStartsAt: A_START,
              windowEndsAt: A_END,
            }),
          ),
        ),
      ).toEqual({ code: 'FULFILLMENT_NOT_ELIGIBLE', details: { reason_codes: ['POLICY'] } });
      expect(await print(requestId)).toBe(before);
    });
  });

  test('a technician of another household is matched, offered, assigned and accepts as before', async () => {
    const { requestId, offeredTech } = await fixtures.matching();
    homes.set(offeredTech.userId, [randomUUID()]);
    listed = [offeredTech.technicianId];
    await generate(requestId);
    const made = await offer(requestId);
    await accept(offeredTech.userId, made.data.offer?.id ?? '');
    expect((await world.loadRequest(requestId)).state).toBe('ASSIGNED');
    const manual = await fixtures.manual();
    await assign(manual.requestId, manual.otherTech.technicianId);
    expect((await world.loadRequest(manual.requestId)).state).toBe('ASSIGNED');
  });

  describe.each(['user', 'homes'] as const)('the %s cannot be read', (source) => {
    test('nobody is a candidate: a job tries again, a person run asks a person', async () => {
      const { requestId, offeredTech } = await fixtures.matching();
      listed = [offeredTech.technicianId];
      failing = source;
      const before = await print(requestId);
      expect(await refusal(generate(requestId, true))).toMatchObject({
        code: 'FULFILLMENT_PORT_UNAVAILABLE',
      });
      expect(await print(requestId)).toBe(before);
      expect((await generate(requestId)).data).toMatchObject({
        routedTo: 'MANUAL_DISPATCH',
        reason: 'ELIGIBILITY_UNDETERMINED',
      });
      expect(await candidatesOf(requestId)).toEqual([]);
    });

    test('no offer is made: a job tries again, a person run asks a person', async () => {
      const { requestId } = await fixtures.offering(false);
      failing = source;
      const before = await print(requestId);
      expect(await refusal(offer(requestId, true))).toMatchObject({
        code: 'FULFILLMENT_PORT_UNAVAILABLE',
      });
      expect(await print(requestId)).toBe(before);
      expect((await offer(requestId)).data).toMatchObject({
        routedTo: 'MANUAL_DISPATCH',
        reason: 'ELIGIBILITY_UNDETERMINED',
      });
      expect(await world.offersOf(requestId)).toEqual([]);
    });

    test('staff cannot assign: the retryable refusal, nothing is written', async () => {
      const { requestId, otherTech } = await fixtures.manual();
      failing = source;
      const before = await print(requestId);
      expect(await refusal(assign(requestId, otherTech.technicianId))).toMatchObject({
        code: 'FULFILLMENT_PORT_UNAVAILABLE',
      });
      expect(await print(requestId)).toBe(before);
    });

    test('an acceptance is refused as retryable, the live offer stays and is accepted afterwards', async () => {
      const { requestId, offeredTech, offerId } = await fixtures.offering();
      failing = source;
      const before = await print(requestId);
      expect(await refusal(accept(offeredTech.userId, offerId ?? ''))).toMatchObject({
        code: 'FULFILLMENT_PORT_UNAVAILABLE',
      });
      for (const job of [true, false]) await refusal(offer(requestId, job));
      expect(await print(requestId)).toBe(before);
      failing = undefined;
      await accept(offeredTech.userId, offerId ?? '');
      expect((await world.offersOf(requestId)).map((o) => o.state)).toEqual(['ACCEPTED']);
    });
  });
});
