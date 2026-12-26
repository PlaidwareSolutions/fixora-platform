import { randomUUID } from 'node:crypto';

import type { Database, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { VisitAction } from '../../domain/state-machines/visit-allowance.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/fulfillment.test-support.js';
import type { RegionTimeZonePort } from '../ports/region-time-zone.js';
import { ALL, EVERY_ROW, at, householdViewer } from './application.test-support.js';
import { createWorld } from './part-b.test-support.js';

/**
 * FIX-TECH-020 (lead ruling; gaps G-TECH-020-1 and 2) against a real PostgreSQL: the arrival length
 * and the zone a technician is told on the job list and the single appointment read. The arrival
 * length must be exactly what the SCHEDULE command then enforces (the real command is run with it and
 * with one minute less); every path the command would refuse for the policy gives `null`; the zone is
 * the port's answer for the request's own region, and unknown is `null`. The reads stay bounded: one
 * preview per distinct scope, one values read per version, one zone read per page, none while the
 * read transaction is open.
 */
const REGION = '11111111-2222-4333-8444-555555555555';
const OTHER_REGION = '11111111-2222-4333-8444-666666666666';
const DENVER_REGION = '11111111-2222-4333-8444-777777777777';
const ALL_WORDS: ReadonlySet<VisitAction> = new Set([
  'RESCHEDULE',
  'CANCEL',
  'MARK_EN_ROUTE',
  'MARK_ARRIVED',
]);

/** A zone port that answers REGION only, and records every call (and whether a transaction was open). */
function zonePort(open: () => number = () => 0) {
  const calls: { ids: readonly string[]; open: number }[] = [];
  const port: RegionTimeZonePort = {
    timeZonesOf: (ids) => {
      calls.push({ ids: [...ids].sort(), open: open() });
      return Promise.resolve(
        new Map(ids.filter((id) => id === REGION).map((id) => [id, 'America/Chicago'])),
      );
    },
  };
  return { port, calls };
}

describe('FIX-TECH-020: the arrival length and the zone a technician is told', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = createWorld({ db, bare });
  const { inTx, user } = world;

  const jobOf = async (app: ReturnType<typeof world.build>['app'], userId: string, id: string) => {
    const page = await app.queries.listMyAssignments(userId, EVERY_ROW, { limit: 50 });
    const item = page.assignments.find((a) => a.service_request_id === id);
    if (item === undefined) throw new Error('the job is not listed');
    return item;
  };

  test('the arrival length is exactly what the schedule command enforces, on the list and on the single read', async () => {
    const zones = zonePort();
    const { app } = world.build({ regionTimeZones: zones.port });
    const t = world.technician();
    const job = await world.seedAssigned(t.technicianId, { serviceRegionId: REGION });
    const item = await jobOf(app, t.userId, job.requestId);
    expect(item.arrival_window_minutes).toBe(120);
    const arrival = item.arrival_window_minutes ?? 0;
    expect(item.time_zone).toBe('America/Chicago');
    const start = at('2026-11-12T10:00:00Z');
    const schedule = (minutes: number) =>
      inTx((tx) =>
        app.commands.scheduleAppointment(tx, {
          actor: user(t.userId),
          operationId: randomUUID(),
          requestId: job.requestId,
          windowStartsAt: start,
          windowEndsAt: new Date(start.getTime() + minutes * 60_000),
        }),
      );
    // one minute less, and one more, are refused for the length; the stated length is accepted
    for (const wrong of [arrival - 1, arrival + 1]) {
      const refused = await appRejection(schedule(wrong));
      expect([refused.code, refused.details]).toEqual([
        'FULFILLMENT_APPOINTMENT_WINDOW_INVALID',
        { reason: 'LENGTH' },
      ]);
    }
    const done = await schedule(arrival);
    const read = await app.queries.getTechnicianAppointment(
      t.userId,
      done.data.appointment.id,
      ALL_WORDS,
    );
    // review m1: the single read states the zone only (no second preview for a length no screen reads)
    expect(read.time_zone).toBe('America/Chicago');
    expect(Object.keys(read)).not.toContain('arrival_window_minutes');
    // G-TECH-020-3: a list row states the same zone, and still no arrival length
    const rows = await app.queries.listMyAppointments(t.userId, EVERY_ROW);
    expect(rows.map((r) => [r.id, r.time_zone])).toEqual([
      [done.data.appointment.id, 'America/Chicago'],
    ]);
    expect(rows.every((r) => !('arrival_window_minutes' in r))).toBe(true);
    // the household's shape: no arrival length; the region's zone since FIX-FUL-006 review m7
    const homeowner = await app.queries.getAppointment(
      done.data.appointment.id,
      householdViewer(job.requester),
    );
    expect(Object.keys(homeowner)).not.toContain('arrival_window_minutes');
    expect(homeowner.time_zone).toBe('America/Chicago');
  });

  test("the value is the active version's, never a constant: a 90-minute version states 90 and the command takes 90", async () => {
    const { app } = world.build({
      active: {
        ...ALL,
        'fulfillment.scheduling': { ...ALL['fulfillment.scheduling'], arrivalWindowMinutes: 90 },
      },
    });
    const t = world.technician();
    const job = await world.seedAssigned(t.technicianId);
    expect((await jobOf(app, t.userId, job.requestId)).arrival_window_minutes).toBe(90);
    const start = at('2026-11-12T10:00:00Z');
    const done = await inTx((tx) =>
      app.commands.scheduleAppointment(tx, {
        actor: user(t.userId),
        operationId: randomUUID(),
        requestId: job.requestId,
        windowStartsAt: start,
        windowEndsAt: new Date(start.getTime() + 90 * 60_000),
      }),
    );
    expect(done.data.appointment.state).toBe('CONFIRMED');
  });

  test('review M1: a version activated after booking that DENIES the request (too soon, too short) states no length, and the command refuses every start', async () => {
    const t = world.technician();
    const job = await world.seedAssigned(t.technicianId);
    const start = at('2026-11-12T10:00:00Z');
    const cases = [
      // the homeowner window starts 45 hours after the request: a two-day lead makes it too soon
      { values: { leadDays: 2 }, reason: 'TOO_SOON', length: 120 },
      // an arrival length longer than the homeowner's 8-hour window: too short, whatever the start
      { values: { arrivalWindowMinutes: 600 }, reason: 'LENGTH', length: 600 },
    ];
    for (const c of cases) {
      const { app } = world.build({
        active: {
          ...ALL,
          'fulfillment.scheduling': { ...ALL['fulfillment.scheduling'], ...c.values },
        },
      });
      expect((await jobOf(app, t.userId, job.requestId)).arrival_window_minutes).toBeNull();
      const refused = await appRejection(
        inTx((tx) =>
          app.commands.scheduleAppointment(tx, {
            actor: user(t.userId),
            operationId: randomUUID(),
            requestId: job.requestId,
            windowStartsAt: start,
            windowEndsAt: new Date(start.getTime() + c.length * 60_000),
          }),
        ),
      );
      expect([refused.code, refused.details]).toEqual([
        'FULFILLMENT_APPOINTMENT_WINDOW_INVALID',
        { reason: c.reason },
      ]);
    }
  });

  test('null wherever the command would refuse for the policy: no version, unreadable values, no preview', async () => {
    const t = world.technician();
    const job = await world.seedAssigned(t.technicianId);
    const builds = [
      world.build({
        active: Object.fromEntries(
          Object.entries(ALL).filter(([name]) => name !== 'fulfillment.scheduling'),
        ),
      }),
      world.build({ policyOptions: { valuesFail: true } }),
      world.build({ policyOptions: { noPreview: true } }),
    ];
    for (const { app } of builds) {
      expect((await jobOf(app, t.userId, job.requestId)).arrival_window_minutes).toBeNull();
    }
    const { app } = world.build();
    expect((await jobOf(app, t.userId, job.requestId)).arrival_window_minutes).toBe(120);
  });

  test('the zone: the request region through the port; no region, an unknown region, a failing or absent port are null', async () => {
    const t = world.technician();
    const known = await world.seedAssigned(t.technicianId, { serviceRegionId: REGION });
    const unknown = await world.seedAssigned(t.technicianId, { serviceRegionId: OTHER_REGION });
    const none = await world.seedAssigned(t.technicianId);
    const zones = zonePort();
    const { app } = world.build({ regionTimeZones: zones.port });
    expect((await jobOf(app, t.userId, known.requestId)).time_zone).toBe('America/Chicago');
    expect((await jobOf(app, t.userId, unknown.requestId)).time_zone).toBeNull();
    expect((await jobOf(app, t.userId, none.requestId)).time_zone).toBeNull();
    const failing = world.build({
      regionTimeZones: { timeZonesOf: () => Promise.reject(new Error('home down')) },
    });
    expect((await jobOf(failing.app, t.userId, known.requestId)).time_zone).toBeNull();
    const absent = world.build();
    expect((await jobOf(absent.app, t.userId, known.requestId)).time_zone).toBeNull();
    // and a colleague is told nothing of these jobs (the list is the caller's own)
    const colleague = world.technician();
    const theirs = await app.queries.listMyAssignments(colleague.userId, EVERY_ROW, { limit: 50 });
    expect(theirs.assignments).toEqual([]);
  });

  test("G-TECH-020-3: each appointment of the list states its own market's zone; no region, an unknown region, a failing or absent port are null", async () => {
    const t = world.technician();
    // two markets with different zones, and two appointments that state no zone
    const start = at('2026-11-12T09:00:00Z');
    const visits = new Map<string, string | null>();
    for (const [serviceRegionId, hours, zone] of [
      [REGION, 0, 'America/Chicago'],
      [DENVER_REGION, 2, 'America/Denver'],
      [OTHER_REGION, 4, null],
      [undefined, 6, null],
    ] as const) {
      const job = await world.seedAssigned(
        t.technicianId,
        serviceRegionId === undefined ? {} : { serviceRegionId },
      );
      const startsAt = new Date(start.getTime() + hours * 3_600_000);
      const done = await inTx((tx) =>
        world.build().app.commands.scheduleAppointment(tx, {
          actor: user(t.userId),
          operationId: randomUUID(),
          requestId: job.requestId,
          windowStartsAt: startsAt,
          windowEndsAt: new Date(startsAt.getTime() + 120 * 60_000),
        }),
      );
      visits.set(done.data.appointment.id, zone);
    }
    let open = 0;
    const calls: { ids: readonly string[]; open: number }[] = [];
    const counted: Pick<Database, 'transaction'> = {
      transaction: (work) =>
        db().transaction(async (tx) => {
          open += 1;
          try {
            return await work(tx);
          } finally {
            open -= 1;
          }
        }),
    };
    const zones = new Map([
      [REGION, 'America/Chicago'],
      [DENVER_REGION, 'America/Denver'],
    ]);
    const { app } = world.build({
      database: counted,
      regionTimeZones: {
        timeZonesOf: (ids) => {
          calls.push({ ids: [...ids].sort(), open });
          return Promise.resolve(zones);
        },
      },
    });
    const rows = await app.queries.listMyAppointments(t.userId, EVERY_ROW);
    expect(new Map(rows.map((r) => [r.id, r.time_zone]))).toEqual(visits);
    expect(rows.every((r) => r.window_starts_at?.endsWith('Z'))).toBe(true);
    // one zone read for the whole page, after the read transaction closed
    expect(calls).toEqual([{ ids: [REGION, DENVER_REGION, OTHER_REGION].sort(), open: 0 }]);
    // nobody's list asks nothing
    expect(await app.queries.listMyAppointments(world.technician().userId, EVERY_ROW)).toEqual([]);
    expect(calls).toHaveLength(1);
    for (const build of [
      world.build(),
      world.build({
        regionTimeZones: { timeZonesOf: () => Promise.reject(new Error('home down')) },
      }),
    ]) {
      const unknown = await build.app.queries.listMyAppointments(t.userId, EVERY_ROW);
      expect(unknown.map((r) => r.time_zone)).toEqual([null, null, null, null]);
    }
  });

  describe('bounds (FIX-FUL-007 review M3 kept)', () => {
    function counting() {
      const seen = { transactions: 0, statements: 0, open: 0 };
      const database: Pick<Database, 'transaction'> = {
        transaction: (work) =>
          db().transaction(async (tx) => {
            seen.transactions += 1;
            seen.open += 1;
            const counted: Transaction = {
              ...tx,
              query: (...args: Parameters<Transaction['query']>) => {
                seen.statements += 1;
                return tx.query(...args);
              },
            };
            try {
              return await work(counted);
            } finally {
              seen.open -= 1;
            }
          }),
      };
      return { seen, database };
    }

    test('review m2: the single read keeps one transaction, one preview, one values read, one pool read and ONE zone read, none with the transaction open', async () => {
      const t = world.technician();
      const job = await world.seedAssigned(t.technicianId, { serviceRegionId: REGION });
      const start = at('2026-11-12T10:00:00Z');
      const done = await inTx((tx) =>
        world.build().app.commands.scheduleAppointment(tx, {
          actor: user(t.userId),
          operationId: randomUUID(),
          requestId: job.requestId,
          windowStartsAt: start,
          windowEndsAt: new Date(start.getTime() + 120 * 60_000),
        }),
      );
      const { seen, database } = counting();
      const zones = zonePort(() => seen.open);
      let values = 0;
      let openAtValues = -1;
      const counted = world.build({
        database,
        regionTimeZones: zones.port,
        policyOptions: {
          onValuesOf: () => {
            values += 1;
            openAtValues = Math.max(openAtValues, seen.open);
          },
        },
      });
      let openAtPreview = -1;
      const standing = world.calls.standing;
      const previews = counted.policy.previews.length;
      const original = counted.policy.preview?.bind(counted.policy);
      if (original === undefined) throw new Error('the fixture port previews');
      (counted.policy as { preview: typeof original }).preview = (request) => {
        openAtPreview = Math.max(openAtPreview, seen.open);
        return original(request);
      };
      const read = await counted.app.queries.getTechnicianAppointment(
        t.userId,
        done.data.appointment.id,
        ALL_WORDS,
      );
      expect(read.time_zone).toBe('America/Chicago');
      expect(seen.transactions).toBe(1);
      expect(seen.statements).toBeLessThanOrEqual(7);
      expect(counted.policy.previews.length - previews).toBe(1);
      expect(values).toBe(1);
      expect(zones.calls).toEqual([{ ids: [REGION], open: 0 }]);
      expect([openAtPreview, openAtValues]).toEqual([0, 0]);
      // merged with FIX-FUL-008: its one standing read joins the bound, outside the transaction too
      expect(world.calls.standing - standing).toBe(1);
    });

    test('a page of jobs: four statements, one preview per distinct scope, one values read per version, one zone read, none inside the transaction', async () => {
      const t = world.technician();
      for (let i = 0; i < 4; i += 1) {
        await world.seedAssigned(t.technicianId, {
          serviceRegionId: i % 2 === 0 ? REGION : OTHER_REGION,
        });
      }
      // a fifth job with ANOTHER scope: one more preview
      await world.seedAssigned(t.technicianId, { scope: { geography: { market: 'other' } } });
      const { seen, database } = counting();
      const zones = zonePort(() => seen.open);
      let values = 0;
      let openAtPreview = -1;
      const counted = world.build({
        database,
        regionTimeZones: zones.port,
        policyOptions: { onValuesOf: () => (values += 1) },
      });
      const previews = counted.policy.previews.length;
      const original = counted.policy.preview?.bind(counted.policy);
      if (original === undefined) throw new Error('the fixture port previews');
      (counted.policy as { preview: typeof original }).preview = (request) => {
        openAtPreview = Math.max(openAtPreview, seen.open);
        return original(request);
      };
      const standing = world.calls.standing;
      const page = await counted.app.queries.listMyAssignments(t.userId, EVERY_ROW, { limit: 50 });
      expect(page.assignments).toHaveLength(5);
      // merged with FIX-FUL-008: one standing read per page, before the transaction
      expect(world.calls.standing - standing).toBe(1);
      expect(seen).toMatchObject({ transactions: 1, statements: 4 });
      expect(counted.policy.previews.length - previews).toBe(2); // two distinct scopes
      expect(values).toBe(1); // one version
      expect(zones.calls).toEqual([{ ids: [OTHER_REGION, REGION].sort(), open: 0 }]);
      expect(openAtPreview).toBe(0);
      expect(page.assignments.map((a) => a.arrival_window_minutes)).toEqual([
        120, 120, 120, 120, 120,
      ]);
    });
  });
});
