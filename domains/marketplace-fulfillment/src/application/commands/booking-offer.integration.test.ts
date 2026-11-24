import { randomUUID } from 'node:crypto';

import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/fulfillment.test-support.js';
import type { TimeWindow } from '../../domain/state-machines/windows.js';
import type { BookingOfferDto } from '../queries/booking-offer.js';
import {
  ALL,
  CHICAGO_REGION,
  FIXTURE,
  SCOPE,
  type Active,
  at,
} from './application.test-support.js';
import { createWorld } from './part-b.test-support.js';

/**
 * FIX-FUL-006 against a real PostgreSQL (plan D-5, test matrix AC-1, AC-3, item 5). The policy port
 * runs the REAL definitions over fixture values (TEST DATA in the decided shapes: the scheduling
 * values of OD-W4-04 and the starting block values of OD-W4-17; nothing here is a system value).
 * The central rule: every block the offer lists is accepted by the real `createServiceRequest` at
 * the same instant, and what it does not list is refused.
 */
describe('FIX-FUL-006: the booking offer equals what the create command accepts', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = createWorld({ db, bare });
  const CHICAGO = 'America/Chicago';
  // Tuesday 24 November 2026, 10 am Central Standard Time
  const TUESDAY = at('2026-11-24T16:00:00Z');

  const build = (
    now: Date,
    active: Active = ALL,
    options: { noPreview?: boolean; valuesFail?: boolean } = {},
  ) => world.build({ active, clock: () => now, policyOptions: options });

  const offerOf = (
    app: ReturnType<typeof build>['app'],
    over: Partial<{ tradeCode: string | null; serviceRegionId: string | null }> = {},
  ): Promise<BookingOfferDto | null> =>
    app.queries.getBookingOffer({
      tradeCode: 'PLUMBING',
      scope: SCOPE,
      serviceRegionId: CHICAGO_REGION,
      ...over,
    });

  const book = (
    app: ReturnType<typeof build>['app'],
    windows: readonly TimeWindow[],
    options: { requester?: string; caseId?: string; propertyId?: string } = {},
  ) =>
    world.inTx((tx) =>
      app.commands.createServiceRequest(tx, {
        actor: world.user(options.requester ?? randomUUID()),
        operationId: randomUUID(),
        propertyId: options.propertyId ?? randomUUID(),
        diagnosis: {
          caseId: options.caseId ?? randomUUID(),
          status: 'CUSTOMER_DECISION',
          tradeCode: 'PLUMBING',
        },
        urgency: 'STANDARD',
        windows,
        postalCode: '77406',
        scope: SCOPE,
        serviceRegionId: CHICAGO_REGION,
      }),
    );
  const asWindow = (w: { starts_at: string; ends_at: string }): TimeWindow => ({
    startsAt: at(w.starts_at),
    endsAt: at(w.ends_at),
  });
  const refusal = async (app: ReturnType<typeof build>['app'], windows: readonly TimeWindow[]) => {
    const error = await appRejection(book(app, windows));
    return [error.code, (error.details as { reason?: string } | undefined)?.reason];
  };

  test('AC-3: the blocks of the active versions in the property zone, from the lead time to the horizon', async () => {
    const { app, policy } = build(TUESDAY);
    const offer = await offerOf(app);
    expect(offer).not.toBeNull();
    if (offer === null) return;
    expect(offer).toMatchObject({
      trade_code: 'PLUMBING',
      urgency: 'STANDARD',
      time_zone: CHICAGO,
      notice: null,
      max_windows: 20,
    });
    // Wednesday 25 afternoon (the morning is less than a day ahead) to Tuesday 8 December morning;
    // no Sunday (29 November, 6 December): 1 + 3x2 + 6x2 + 2 + 1
    expect(offer.allowed_windows).toHaveLength(22);
    expect(offer.allowed_windows[0]).toEqual({
      starts_at: '2026-11-25T18:00:00.000Z',
      ends_at: '2026-11-25T23:00:00.000Z',
      part_of_day: 'AFTERNOON',
    });
    expect(offer.allowed_windows.at(-1)).toEqual({
      starts_at: '2026-12-08T14:00:00.000Z',
      ends_at: '2026-12-08T18:00:00.000Z',
      part_of_day: 'MORNING',
    });
    // a read records nothing: previews only, no evaluation
    expect(policy.requests).toHaveLength(0);
    expect(policy.previews.map((p) => p.policyName).sort()).toEqual([
      'fulfillment.booking-blocks',
      'fulfillment.scheduling',
    ]);
  });

  test('AC-1: every offered block is accepted by the create command at the same instant, alone and together', async () => {
    const { app } = build(TUESDAY);
    const offer = await offerOf(app);
    if (offer === null) throw new Error('no offer');
    for (const offered of offer.allowed_windows) {
      const created = await book(app, [asWindow(offered)]);
      expect(created.outcome).toBe('created');
    }
    const together = await book(
      app,
      offer.allowed_windows.slice(0, offer.max_windows).map(asWindow),
    );
    expect(together.outcome).toBe('created');
  });

  test('AC-1: a block the offer does not list is refused, each with its reason', async () => {
    const { app } = build(TUESDAY);
    // Wednesday 25 morning: less than a day ahead
    expect(
      await refusal(app, [
        { startsAt: at('2026-11-25T14:00:00Z'), endsAt: at('2026-11-25T18:00:00Z') },
      ]),
    ).toEqual(['FULFILLMENT_WINDOWS_INVALID', 'TOO_SOON']);
    // Tuesday 8 December afternoon: past the horizon
    expect(
      await refusal(app, [
        { startsAt: at('2026-12-08T18:00:00Z'), endsAt: at('2026-12-08T23:00:00Z') },
      ]),
    ).toEqual(['FULFILLMENT_WINDOWS_INVALID', 'TOO_FAR']);
    for (const windows of [
      // Sunday 29 November morning: a block's hours on a day not offered
      [{ startsAt: at('2026-11-29T14:00:00Z'), endsAt: at('2026-11-29T18:00:00Z') }],
      // Thursday 26 morning shifted by a minute
      [{ startsAt: at('2026-11-26T14:01:00Z'), endsAt: at('2026-11-26T18:01:00Z') }],
      // Thursday 26, the two blocks as one window
      [{ startsAt: at('2026-11-26T14:00:00Z'), endsAt: at('2026-11-26T23:00:00Z') }],
      // the morning block read in UTC instead of the property's zone
      [{ startsAt: at('2026-11-26T08:00:00Z'), endsAt: at('2026-11-26T12:00:00Z') }],
      // one offered block and one that is not
      [
        { startsAt: at('2026-11-26T14:00:00Z'), endsAt: at('2026-11-26T18:00:00Z') },
        { startsAt: at('2026-11-26T15:00:00Z'), endsAt: at('2026-11-26T19:00:00Z') },
      ],
    ]) {
      expect(await refusal(app, windows)).toEqual([
        'FULFILLMENT_WINDOWS_INVALID',
        'WINDOW_NOT_OFFERED',
      ]);
    }
  });

  test('AC-3 across daylight-saving changes: the offered blocks keep their wall-clock hours and are accepted', async () => {
    for (const [now, expected] of [
      // Wednesday 10 March 2027 noon CST: Saturday 13 (CST) and Monday 15 (CDT) mornings
      [at('2027-03-10T18:00:00Z'), ['2027-03-13T14:00:00.000Z', '2027-03-15T13:00:00.000Z']],
      // Wednesday 28 October 2026 noon CDT: Saturday 31 (CDT) and Monday 2 November (CST) mornings
      [at('2026-10-28T17:00:00Z'), ['2026-10-31T13:00:00.000Z', '2026-11-02T14:00:00.000Z']],
    ] as const) {
      const { app } = build(now);
      const offer = await offerOf(app);
      const starts = offer?.allowed_windows.map((w) => w.starts_at) ?? [];
      for (const start of expected) {
        expect(starts).toContain(start);
        const block = offer?.allowed_windows.find((w) => w.starts_at === start);
        if (block === undefined) throw new Error('no block');
        expect((await book(app, [asWindow(block)])).outcome).toBe('created');
      }
    }
  });

  test('AC-3: a new version changes the blocks without a deploy', async () => {
    const values: Active = {
      ...ALL,
      'fulfillment.booking-blocks': { ...FIXTURE['fulfillment.booking-blocks'] },
    };
    const { app } = build(TUESDAY, values);
    const before = await offerOf(app);
    Object.assign(values['fulfillment.booking-blocks'] ?? {}, {
      afternoonStartMinute: 780,
      offeredWeekdays: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
    });
    const after = await offerOf(app);
    expect(before?.allowed_windows.some((w) => w.starts_at === '2026-11-28T14:00:00.000Z')).toBe(
      true,
    );
    expect(after?.allowed_windows.some((w) => w.starts_at.startsWith('2026-11-28'))).toBe(false);
    expect(
      after?.allowed_windows
        .filter((w) => w.part_of_day === 'AFTERNOON')
        .map((w) => w.starts_at)[0],
    ).toBe('2026-11-25T19:00:00.000Z');
  });

  test('no offer, and no reason, when anything the create command checks would fail', async () => {
    const without = (name: keyof typeof FIXTURE): Active => {
      const active: Active = { ...ALL };
      delete active[name];
      return active;
    };
    const cases: [string, Promise<BookingOfferDto | null>][] = [
      ['no scheduling version', offerOf(build(TUESDAY, without('fulfillment.scheduling')).app)],
      ['no blocks version', offerOf(build(TUESDAY, without('fulfillment.booking-blocks')).app)],
      [
        'scheduling values invalid',
        offerOf(
          build(TUESDAY, {
            ...ALL,
            'fulfillment.scheduling': {
              ...FIXTURE['fulfillment.scheduling'],
              arrivalWindowMinutes: 0,
            },
          }).app,
        ),
      ],
      [
        'block values invalid',
        offerOf(
          build(TUESDAY, {
            ...ALL,
            'fulfillment.booking-blocks': {
              ...FIXTURE['fulfillment.booking-blocks'],
              morningEndMinute: 900,
            },
          }).app,
        ),
      ],
      [
        'a block shorter than the arrival window',
        offerOf(
          build(TUESDAY, {
            ...ALL,
            'fulfillment.scheduling': {
              ...FIXTURE['fulfillment.scheduling'],
              arrivalWindowMinutes: 301,
            },
          }).app,
        ),
      ],
      ['trade not on the list', offerOf(build(TUESDAY).app, { tradeCode: 'HVAC' })],
      ['the result names no trade', offerOf(build(TUESDAY).app, { tradeCode: null })],
      ['no region', offerOf(build(TUESDAY).app, { serviceRegionId: null })],
      [
        'a region the zone port does not know',
        offerOf(build(TUESDAY).app, { serviceRegionId: randomUUID() }),
      ],
      [
        'the zone port fails',
        offerOf(
          world.build({
            clock: () => TUESDAY,
            regionTimeZones: { timeZonesOf: () => Promise.reject(new Error('home down')) },
          }).app,
        ),
      ],
      ['no preview on the port', offerOf(build(TUESDAY, ALL, { noPreview: true }).app)],
      ['values unreadable', offerOf(build(TUESDAY, ALL, { valuesFail: true }).app)],
    ];
    for (const [name, answer] of cases) expect([name, await answer]).toEqual([name, null]);
  });

  test('the create command refuses what the offer withholds: no zone, a failing zone source, no blocks version', async () => {
    const { app } = build(TUESDAY);
    const block = { startsAt: at('2026-11-26T14:00:00Z'), endsAt: at('2026-11-26T18:00:00Z') };
    const noZone = await appRejection(
      world.inTx((tx) =>
        app.commands.createServiceRequest(tx, {
          actor: world.user(randomUUID()),
          operationId: randomUUID(),
          propertyId: randomUUID(),
          diagnosis: { caseId: randomUUID(), status: 'CUSTOMER_DECISION', tradeCode: 'PLUMBING' },
          urgency: 'STANDARD',
          windows: [block],
          postalCode: '77406',
          scope: SCOPE,
          serviceRegionId: randomUUID(),
        }),
      ),
    );
    expect(noZone.code).toBe('FULFILLMENT_BOOKING_POLICY_UNAVAILABLE');
    const failing = world.build({
      clock: () => TUESDAY,
      regionTimeZones: { timeZonesOf: () => Promise.reject(new Error('home down')) },
    }).app;
    expect((await appRejection(book(failing, [block]))).code).toBe('FULFILLMENT_PORT_UNAVAILABLE');
    const active: Active = { ...ALL };
    delete active['fulfillment.booking-blocks'];
    const noBlocks = await appRejection(book(build(TUESDAY, active).app, [block]));
    expect(noBlocks.code).toBe('FULFILLMENT_BOOKING_POLICY_UNAVAILABLE');
  });

  test('D-8: the caller sees only their own requests of this case on this property, newest first', async () => {
    const caseId = randomUUID();
    const propertyId = randomUUID();
    const me = randomUUID();
    const later = at('2026-11-24T16:05:00Z');
    const block = { startsAt: at('2026-11-26T14:00:00Z'), endsAt: at('2026-11-26T18:00:00Z') };
    const mine = { requester: me, caseId, propertyId };
    const first = await book(build(TUESDAY).app, [block], mine);
    const second = await book(build(later).app, [block], mine);
    await book(build(TUESDAY).app, [block], { ...mine, requester: randomUUID() });
    await book(build(TUESDAY).app, [block], { requester: me, propertyId });
    const list = (c: string, p: string) =>
      build(later).app.queries.listCaseServiceRequests(c, p, me);
    const listed = await list(caseId, propertyId);
    expect(listed.map((r) => r.id)).toEqual([second.aggregateId, first.aggregateId]);
    expect(Object.keys(listed[0] ?? {}).sort()).toEqual(
      ['id', 'postal_code', 'state', 'state_changed_at', 'trade_code', 'version'].sort(),
    );
    expect(await list(randomUUID(), propertyId)).toEqual([]);
    expect(await list(caseId, randomUUID())).toEqual([]);
  });

  test('item 5: a request booked as blocks is scheduled by the technician inside one block', async () => {
    world.resetClock();
    const t = world.technician();
    const morning = { startsAt: at('2026-11-12T08:00:00Z'), endsAt: at('2026-11-12T12:00:00Z') };
    const seeded = await world.seedAssigned(t.technicianId, { windows: [morning] });
    const { app } = world.build();
    const scheduled = await world.inTx((tx) =>
      app.commands.scheduleAppointment(tx, {
        actor: world.user(seeded.userId),
        operationId: randomUUID(),
        requestId: seeded.requestId,
        windowStartsAt: at('2026-11-12T09:00:00Z'),
        windowEndsAt: at('2026-11-12T11:00:00Z'),
      }),
    );
    expect(scheduled.data.appointment.state).toBe('CONFIRMED');
  });
});
