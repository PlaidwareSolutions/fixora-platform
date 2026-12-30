import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { useTestDatabase } from '../../infrastructure/repositories/fulfillment.test-support.js';
import { STAFF_TAKEOVER_REASONS } from '../../domain/value-objects/staff-reasons.js';
import type { EligibilitySourcesPort } from '../ports/eligibility-sources.js';
import { createCandidatePool } from './candidate-assembly.js';
import { SYSTEM_MATCHING, WIDE } from './part-b.test-support.js';
import type { WorldOptions } from './part-b.test-support.js';
import { A_END, A_START, createFixtures, fingerprint, proofWorld } from './proving.test-support.js';

/**
 * Nobody works on a job of their own household ("independent" as in OD-SVC-003-04), on PostgreSQL through the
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
        // a user missing from the answer is not "nobody's row"
        userId:
          failing === 'user' ? (undefined as never) : (world.userOfTech.get(technicianId) ?? null),
        skillIds: [SKILL],
        availability: WIDE,
        coverage: 'POSTAL_CODE',
      }),
    requirementSet: () =>
      Promise.resolve({ requiredCredentialCodes: [], requiredSkillIds: [] } as never),
    blockState: () => Promise.resolve('CLEAR'),
    regionKnown: () => Promise.resolve(true),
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
  const plan = (requestId: string, userId: string, options: WorldOptions = {}) =>
    inTx((tx) =>
      world.build({ pool, ...options }).app.commands.scheduleAppointment(tx, {
        actor: user(userId),
        ...command(requestId),
        windowStartsAt: A_START,
        windowEndsAt: A_END,
      }),
    );
  /** What dispatch staff see of the request: in the open exceptions, and by its id. */
  const staffView = async (requestId: string) => ({
    listed: (await app().queries.listOpenDispatchExceptions())
      .filter((e) => e.service_request_id === requestId)
      .map((e) => [e.state, e.reason]),
    byId: (await app().queries.getDispatchRequest(requestId)).reason,
  });
  const flags = async (requestId: string) =>
    (
      await db().transaction((tx) =>
        tx.query<{ technician_id: string; reason_codes: string[] }>(
          "SELECT technician_id, reason_codes FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1 AND decision_code = 'ASSIGNED_TECHNICIAN_UNAVAILABLE'",
          [requestId],
        ),
      )
    ).rows;
  const takeOver = async (requestId: string) => {
    const { version } = await world.loadRequest(requestId);
    return inTx((tx) =>
      app().commands.takeOverServiceRequest(tx, {
        actor: user(randomUUID()),
        ...command(requestId),
        expectedVersion: version,
        reasonCode: STAFF_TAKEOVER_REASONS[0] ?? '',
      }),
    );
  };
  const REFUSED = { code: 'FULFILLMENT_NOT_ELIGIBLE', details: { reason_codes: ['POLICY'] } };
  const FLAGGED = 'TECHNICIAN_OWN_HOUSEHOLD';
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

    test('who accepts too late is told the offer is over', async () => {
      const { requestId, offeredTech, offerId } = await fixtures.offering();
      await join(requestId, offeredTech.technicianId);
      const userId = world.userOfTech.get(offeredTech.technicianId) ?? '';
      world.setNow((await world.offersOf(requestId))[0]?.expiresAt ?? new Date(NaN));
      expect(await refusal(accept(userId, offerId ?? ''))).toMatchObject({
        code: 'FULFILLMENT_OFFER_EXPIRED',
      });
      // while the check cannot be made it is "try again", before the end and after it
      failing = 'user';
      expect(await refusal(accept(userId, offerId ?? ''))).toMatchObject({
        code: 'FULFILLMENT_PORT_UNAVAILABLE',
      });
    });

    test('cannot plan a new visit for a job they hold, is not told why, and staff find the job until they take it over', async () => {
      const { requestId, offeredTech, otherTech } = await fixtures.assigned();
      await join(requestId, offeredTech.technicianId);
      const userId = world.userOfTech.get(offeredTech.technicianId) ?? '';
      expect((await staffView(requestId)).listed).toEqual([]);
      const { version } = await world.loadRequest(requestId);
      expect(await refusal(plan(requestId, userId))).toEqual(REFUSED);
      // nothing else is written: the job, its assignment and its visits stay as they are
      expect(await world.loadRequest(requestId)).toMatchObject({ state: 'ASSIGNED', version });
      expect(await staffView(requestId)).toEqual({
        listed: [['ASSIGNED', FLAGGED]],
        byId: FLAGGED,
      });
      // once, however often they try, at the same moment included
      await Promise.all([1, 2, 3].map(() => refusal(plan(requestId, userId))));
      expect(await flags(requestId)).toEqual([
        { technician_id: offeredTech.technicianId, reason_codes: [FLAGGED] },
      ]);
      await takeOver(requestId);
      expect((await staffView(requestId)).byId).toBe('STAFF_TAKEOVER');
      await assign(requestId, otherTech.technicianId);
      expect((await staffView(requestId)).listed).toEqual([]);
    });
  });

  describe('telling staff about an assignment that is not independent', () => {
    const partyWith = async () => {
      const ctx = await fixtures.assigned();
      homes.set(ctx.offeredTech.userId, [await homeOf(ctx.requestId)]);
      return ctx;
    };

    test('a record that cannot be written leaves the refusal as it is; the next refusal writes it', async () => {
      const { requestId, offeredTech } = await partyWith();
      const broken = { transaction: () => Promise.reject(new Error('no connection')) };
      for (const refusalDatabase of [broken, null]) {
        expect(await refusal(plan(requestId, offeredTech.userId, { refusalDatabase }))).toEqual(
          REFUSED,
        );
      }
      expect(await flags(requestId)).toEqual([]);
      await refusal(plan(requestId, offeredTech.userId));
      expect(await flags(requestId)).toHaveLength(1);
    });

    test('a takeover that commits first leaves nothing to tell', async () => {
      const { requestId, offeredTech } = await partyWith();
      const late: NonNullable<WorldOptions['refusalDatabase']> = {
        transaction: async (work) => {
          await takeOver(requestId);
          return db().transaction(work);
        },
      };
      expect(await refusal(plan(requestId, offeredTech.userId, { refusalDatabase: late }))).toEqual(
        REFUSED,
      );
      expect(await flags(requestId)).toEqual([]);
      expect((await staffView(requestId)).byId).toBe('STAFF_TAKEOVER');
    });

    const later = () => {
      world.setNow(new Date(world.now.getTime() + 1_000));
    };
    /** A refused visit whose record is written while a takeover of the request, and `then`, commit. */
    const refusedDuringTakeover = async (
      requestId: string,
      userId: string,
      then: () => Promise<unknown> = () => Promise.resolve(),
    ) => {
      let moved = false;
      const during: NonNullable<WorldOptions['refusalDatabase']> = {
        transaction: (work) =>
          db().transaction((tx) =>
            work({
              ...tx,
              query: async (sql: string, values?: readonly unknown[]) => {
                // the assignment was read as live; the time of the record is not taken yet
                if (!moved && !sql.includes('fulfillment.assignments')) {
                  moved = true;
                  later();
                  await takeOver(requestId);
                  await then();
                  later();
                }
                return tx.query(sql, values as never);
              },
            } as typeof tx),
          ),
      };
      expect(await refusal(plan(requestId, userId, { refusalDatabase: during }))).toEqual(REFUSED);
      expect(moved).toBe(true);
      // the record is there, and it is later than the takeover
      expect(await flags(requestId)).toHaveLength(1);
    };

    test('a takeover that commits while the record is being written: staff read the takeover', async () => {
      const { requestId, offeredTech, otherTech } = await partyWith();
      await refusedDuringTakeover(requestId, offeredTech.userId);
      expect(await staffView(requestId)).toEqual({
        listed: [['MANUAL_DISPATCH', 'STAFF_TAKEOVER']],
        byId: 'STAFF_TAKEOVER',
      });
      later();
      await assign(requestId, otherTech.technicianId);
      expect(await staffView(requestId)).toEqual({ listed: [], byId: 'STAFF_TAKEOVER' });
    });

    test('nor about another technician who was assigned in the same moment', async () => {
      const { requestId, offeredTech, otherTech } = await partyWith();
      await refusedDuringTakeover(requestId, offeredTech.userId, () =>
        assign(requestId, otherTech.technicianId),
      );
      // the record is later than the new assignment, and it is about somebody else
      expect(await staffView(requestId)).toEqual({ listed: [], byId: 'STAFF_TAKEOVER' });
    });

    test('nor does that record speak about a new assignment of the same technician', async () => {
      const { requestId, offeredTech } = await partyWith();
      await refusedDuringTakeover(requestId, offeredTech.userId);
      // the home is no longer one of theirs
      homes.clear();
      later();
      await assign(requestId, offeredTech.technicianId);
      expect(await staffView(requestId)).toEqual({ listed: [], byId: 'STAFF_TAKEOVER' });
    });

    test('another refusal is not told as this one, and neither is a check that could not be made', async () => {
      const { requestId, offeredTech } = await partyWith();
      failing = 'homes';
      expect(await refusal(plan(requestId, offeredTech.userId))).toMatchObject({
        code: 'FULFILLMENT_PORT_UNAVAILABLE',
      });
      failing = undefined;
      const blocked = createCandidatePool(
        { ...sources, evaluate: () => Promise.resolve({ reasons: ['ELIGIBILITY_BLOCKED'] }) },
        { clock: () => world.now, listLimit: 10 },
      );
      expect(await refusal(plan(requestId, offeredTech.userId, { pool: blocked }))).toEqual(
        REFUSED,
      );
      expect(await flags(requestId)).toEqual([]);
    });
  });

  test('a visit that is already agreed goes on: it can be moved, with the check down too', async () => {
    const { requestId, offeredTech, appointmentId } = await fixtures.scheduled();
    homes.set(offeredTech.userId, [await homeOf(requestId)]);
    failing = 'homes';
    await inTx((tx) =>
      app().commands.rescheduleAppointment(tx, {
        actor: user(offeredTech.userId),
        operationId: randomUUID(),
        appointmentId: appointmentId ?? '',
        side: 'TECHNICIAN',
        windowStartsAt: new Date(A_START.getTime() + 3_600_000),
        windowEndsAt: new Date(A_END.getTime() + 3_600_000),
      }),
    );
    expect((await world.loadRequest(requestId)).state).toBe('SCHEDULED');
    expect(await flags(requestId)).toEqual([]);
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
