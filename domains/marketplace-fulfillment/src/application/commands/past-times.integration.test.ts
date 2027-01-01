import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as testing from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import type { ScheduledJob } from '@fixora/platform-scheduler';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { useTestDatabase } from '../../infrastructure/repositories/fulfillment.test-support.js';
import {
  ALL,
  type Active,
  type PolicyPortOptions,
  BOOKED_BLOCKS,
  FIXTURE,
  FIXTURE_REGION,
  SCOPE,
  at,
} from './application.test-support.js';
import { createWorld } from './part-b.test-support.js';

/**
 * Booked times that pass while a request waits, on PostgreSQL: such a visit is neither offered nor
 * accepted. The seeded request is booked for 09:00 to 17:00 and an arrival window takes two hours (test
 * data), so 15:00 is the last moment at which one still fits.
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });

const LAST = at('2026-11-12T15:00:00.000Z');
const TOO_LATE = at('2026-11-12T15:00:00.001Z');
const DAYS_LATER = at('2026-11-20T12:00:00Z');
const NEXT_DAY = { startsAt: at('2026-11-13T09:00:00Z'), endsAt: at('2026-11-13T17:00:00Z') };
const FIRST_DAY = { startsAt: at('2026-11-12T09:00:00Z'), endsAt: at('2026-11-12T17:00:00Z') };

const run = (job: ScheduledJob) =>
  runWithContext({ request_id: `job-${randomUUID()}`, correlation_id: randomUUID() }, () =>
    job.run({
      signal: new AbortController().signal,
      correlationId: randomUUID(),
      runBoundMs: 30_000,
      boundReached: () => false,
    }),
  );

describe('booked times that have passed', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = createWorld({ db, bare, outbox, readOutbox: readOutboxEvents });
  const { inTx, user, setNow } = world;
  const app = () => world.build().app;

  beforeEach(async () => {
    await db().transaction((tx) =>
      tx.query("UPDATE fulfillment.service_requests SET state = 'CANCELLED'"),
    );
    world.poolCandidates.length = 0;
    world.resetClock();
  });

  const ready = async (
    technicians: readonly { technicianId: string }[] = [world.technician()],
    windows = [FIRST_DAY],
  ): Promise<string> =>
    (
      await world.seedOffering(
        technicians.map((t) => t.technicianId),
        { offers: false, windows },
      )
    ).requestId;
  const staffOffer = async (requestId: string) =>
    (
      await inTx((tx) =>
        app().commands.offerJob(tx, {
          actor: user(randomUUID()),
          operationId: randomUUID(),
          requestId,
        }),
      )
    ).data;
  const jobOffer = () => run(world.buildWorker().dispatchRetry);
  const listed = async (id: string) =>
    (await app().queries.listOpenDispatchExceptions()).find((e) => e.service_request_id === id);
  const wentToAPerson = async (id: string) => {
    expect(await world.offersOf(id)).toHaveLength(0);
    expect((await world.loadRequest(id)).state).toBe('MANUAL_DISPATCH');
    expect(await listed(id)).toMatchObject({ state: 'MANUAL_DISPATCH', reason: 'NO_WINDOWS' });
  };

  test('all over: the job sends every such request of a page to a person and offers none', async () => {
    const t = world.technician();
    const ids: string[] = [];
    for (let i = 0; i < 50; i += 1) ids.push(await ready([t]));
    setNow(DAYS_LATER);
    expect((await jobOffer()).summary).toMatchObject({ scanned: 50, done: 50, failed: 0 });
    for (const id of ids) await wentToAPerson(id);
  });

  test('all over: an offer by staff goes the same way', async () => {
    const id = await ready();
    setNow(DAYS_LATER);
    expect(await staffOffer(id)).toMatchObject({
      routedTo: 'MANUAL_DISPATCH',
      reason: 'NO_WINDOWS',
      offer: null,
    });
    await wentToAPerson(id);
  });

  test('the last moment at which a visit still fits is offered, the one after it is not', async () => {
    const [last, late] = [await ready(), await ready()];
    setNow(LAST);
    expect(await staffOffer(last)).toMatchObject({ routedTo: 'OFFERING', reason: null });
    expect((await world.offersOf(last)).map((o) => o.state)).toEqual(['OFFERED']);
    setNow(TOO_LATE);
    expect(await staffOffer(late)).toMatchObject({ reason: 'NO_WINDOWS' });
    await wentToAPerson(late);
  });

  test('some times are left: only they count, and a technician who is free in none of them is passed over', async () => {
    const [gone, free] = [world.technician(), world.technician()];
    // ranked first, but free on the first day only
    world.availability.set(gone.technicianId, [FIRST_DAY]);
    world.availability.set(free.technicianId, [NEXT_DAY]);
    const id = await ready([gone, free], [FIRST_DAY, NEXT_DAY]);
    setNow(TOO_LATE);
    await jobOffer();
    expect((await world.offersOf(id)).map((o) => o.technicianId)).toEqual([free.technicianId]);
  });

  test('a technician whose time left was booked by another visit is passed over', async () => {
    const [busy, free] = [world.technician(), world.technician()];
    const other = await world.seedAssigned(busy.technicianId);
    await inTx((tx) =>
      app().commands.scheduleAppointment(tx, {
        actor: user(busy.userId),
        operationId: randomUUID(),
        requestId: other.requestId,
        windowStartsAt: at('2026-11-12T15:00:00Z'),
        windowEndsAt: at('2026-11-12T17:00:00Z'),
      }),
    );
    const id = await ready([busy, free]);
    setNow(at('2026-11-12T14:00:00Z'));
    await staffOffer(id);
    expect((await world.offersOf(id)).map((o) => o.technicianId)).toEqual([free.technicianId]);
  });

  test('over before anybody was matched: the reason is the same', async () => {
    world.poolCandidates.push(world.technician().technicianId);
    const { aggregateId: requestId } = await inTx((tx) =>
      app().commands.createServiceRequest(tx, {
        actor: user(randomUUID()),
        operationId: randomUUID(),
        propertyId: randomUUID(),
        diagnosis: { caseId: randomUUID(), status: 'CUSTOMER_DECISION', tradeCode: 'PLUMBING' },
        urgency: 'STANDARD',
        windows: BOOKED_BLOCKS,
        postalCode: '77406',
        scope: SCOPE,
        serviceRegionId: FIXTURE_REGION,
      }),
    );
    setNow(DAYS_LATER);
    await run(world.buildWorker().matchServiceRequest);
    await wentToAPerson(requestId);
  });

  const codeOf = async (work: () => Promise<unknown>): Promise<string | undefined> => {
    const error: unknown = await work().catch((caught: unknown) => caught);
    return isAppError(error) ? error.code : undefined;
  };

  describe('acceptance', () => {
    const offered = async (later: Active = ALL, policyOptions: PolicyPortOptions = {}) => {
      const t = world.technician();
      const id = await ready([t]);
      setNow(at('2026-11-12T14:30:00Z'));
      await staffOffer(id);
      const [offer] = await world.offersOf(id);
      if (offer === undefined) throw new Error('no offer');
      const accept = () =>
        inTx((tx) =>
          world.build({ active: later, policyOptions }).app.commands.acceptJobOffer(tx, {
            actor: user(t.userId),
            operationId: randomUUID(),
            offerId: offer.id,
          }),
        );
      return { id, accept, t };
    };

    test('at the last moment it is accepted', async () => {
      const { id, accept } = await offered();
      setNow(LAST);
      await accept();
      expect((await world.loadRequest(id)).state).toBe('ASSIGNED');
    });

    test('after it the offer counts as expired, nothing is written, and the request reaches a person', async () => {
      const { id, accept } = await offered();
      const before = await world.loadRequest(id);
      setNow(TOO_LATE);
      expect(await codeOf(accept)).toBe('FULFILLMENT_OFFER_EXPIRED');
      expect(await world.loadRequest(id)).toEqual(before);
      expect((await world.offersOf(id)).map((o) => o.state)).toEqual(['OFFERED']);
      // at the same moment the job closes it: it is not left open for the rest of the two hours
      const worker = world.buildWorker();
      await run(worker.expireJobOffers);
      await run(worker.dispatchRetry);
      expect((await world.offersOf(id)).map((o) => o.state)).toEqual(['EXPIRED']);
      expect((await world.loadRequest(id)).state).toBe('MANUAL_DISPATCH');
      // the events say the real end
      const ends = (await world.eventsOfRequest(id)).flatMap((e) => {
        const payload = e.payload_json as { readonly expires_at?: string };
        return payload.expires_at === undefined ? [] : [`${e.event_type} ${payload.expires_at}`];
      });
      expect(ends.sort()).toEqual([
        `fixora.marketplace_fulfillment.job_offer_expired ${TOO_LATE.toISOString()}`,
        `fixora.marketplace_fulfillment.job_offered ${TOO_LATE.toISOString()}`,
      ]);
    });

    test('a longer window decided after the offer: acceptance asks again and refuses', async () => {
      const { id, accept } = await offered({
        ...ALL,
        'fulfillment.scheduling': {
          ...FIXTURE['fulfillment.scheduling'],
          arrivalWindowMinutes: 180,
        },
      });
      expect(await codeOf(accept)).toBe('FULFILLMENT_OFFER_EXPIRED');
      expect((await world.offersOf(id)).map((o) => o.state)).toEqual(['OFFERED']);
    });

    test('a booking that cannot be judged is not said to be a matter of the technician', async () => {
      const { 'fulfillment.scheduling': gone, ...rest } = ALL;
      expect(gone).toBeDefined();
      expect(await codeOf((await offered(rest)).accept)).toBe(
        'FULFILLMENT_BOOKING_POLICY_UNAVAILABLE',
      );
      expect(await codeOf((await offered(ALL, { valuesFail: true })).accept)).toBe(
        'FULFILLMENT_POLICY_UNAVAILABLE',
      );
      const otherTrade = {
        ...ALL,
        'fulfillment.scheduling': {
          ...FIXTURE['fulfillment.scheduling'],
          bookableTradeCodes: [],
        },
      };
      expect(await codeOf((await offered(otherTrade)).accept)).toBe(
        'FULFILLMENT_BOOKING_POLICY_UNAVAILABLE',
      );
    });

    test('a technician whose own times are now on other days may still accept', async () => {
      const { id, accept, t } = await offered();
      world.availability.set(t.technicianId, [
        { startsAt: at('2026-11-20T09:00:00Z'), endsAt: at('2026-11-20T17:00:00Z') },
      ]);
      await accept();
      expect((await world.loadRequest(id)).state).toBe('ASSIGNED');
    });
  });

  test('the end of an offer: two hours, or the last moment a visit fits when that is sooner', async () => {
    const endOf = async (now: Date): Promise<string | undefined> => {
      const id = await ready();
      setNow(now);
      await staffOffer(id);
      return (await world.offersOf(id))[0]?.expiresAt?.toISOString();
    };
    expect(await endOf(at('2026-11-12T10:00:00Z'))).toBe('2026-11-12T12:00:00.000Z');
    expect(await endOf(at('2026-11-12T13:00:00Z'))).toBe('2026-11-12T15:00:00.000Z');
    expect(await endOf(at('2026-11-12T13:00:01Z'))).toBe(TOO_LATE.toISOString());
    expect(await endOf(at('2026-11-12T14:59:00Z'))).toBe(TOO_LATE.toISOString());
    // the smallest there is: made at the last moment, over right after it
    expect(await endOf(LAST)).toBe(TOO_LATE.toISOString());
  });
});
