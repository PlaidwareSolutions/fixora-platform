import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import * as testing from '@fixora/platform-database/testing';
import { runWithContext } from '@fixora/platform-observability';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { EligibilityBlock } from '../../domain/state-machines/eligibility.js';
import {
  appRejection,
  useTestDatabase,
} from '../../infrastructure/repositories/fulfillment.test-support.js';
import type { AreaTechniciansPort } from '../ports/area-technicians.js';
import type { CandidatePoolPort } from '../ports/candidate-pool.js';
import {
  TECHNICIAN_LIST_LIMIT,
  TECHNICIAN_PAGE,
  type TechniciansForRequestInput,
} from '../queries/technicians-for-request.js';
import { NOW } from './application.test-support.js';
import { IndependenceUnavailable } from './candidate-assembly.js';
import { type WorldOptions, createWorld } from './part-b.test-support.js';

/**
 * `ListTechniciansForRequest` against a real PostgreSQL, over a scripted Supply answer and a scripted
 * eligibility: only for a request that waits for a person, nothing of a person, the caller's own rows
 * left out, whatever is not known never a yes, and every page on record before it is shown.
 */
describe('ListTechniciansForRequest', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = createWorld({ db, bare });
  const STAFF = randomUUID();
  const waiting = async (options: Parameters<typeof world.seedOffering>[1] = {}) => {
    const { requestId } = await world.seedOffering([], { offers: false, ...options });
    await world.inTx((tx) =>
      world.build().app.commands.escalateManualDispatch(tx, {
        actor: world.user(STAFF),
        operationId: randomUUID(),
        requestId,
        reasonCode: 'NO_ELIGIBLE_TECHNICIAN',
      }),
    );
    return requestId;
  };
  const named = (ids: readonly string[], more = false): AreaTechniciansPort => ({
    techniciansForArea: () =>
      Promise.resolve({
        technicians: ids.map((technicianId, i) => ({
          technicianId,
          companyName: `Company ${String(i + 1)}`,
        })),
        more,
      }),
  });
  const appWith = (areaTechnicians: AreaTechniciansPort | undefined, options: WorldOptions = {}) =>
    world.build({ ...options, ...(areaTechnicians === undefined ? {} : { areaTechnicians }) }).app;
  /** As a route calls it: with the ids of the HTTP request an audit row needs. */
  const list = (app: ReturnType<typeof appWith>, input: TechniciansForRequestInput) =>
    runWithContext({ request_id: `req-${randomUUID()}`, correlation_id: randomUUID() }, () =>
      app.queries.listTechniciansForRequest(input),
    );
  const audited = async (requestId: string, reader: string = STAFF) =>
    (await readAuditEvents(db(), { actorId: reader })).filter(
      (row) => row.action === 'service_request.list_technicians' && row.resource_id === requestId,
    );
  const pool = (answer: CandidatePoolPort['assessOne']): CandidatePoolPort => ({
    assess: () => Promise.reject(new Error('the list asks one by one')),
    assessOne: answer,
  });

  test('each technician with the company, whether they may take the job now and why not; what is not known is never a yes', async () => {
    const requestId = await waiting({ serviceRegionId: randomUUID() });
    const ids: string[] = Array.from({ length: 8 }, () => world.technician().technicianId);
    const refused = (...blocks: EligibilityBlock[]) => ({ outcome: 'INELIGIBLE' as const, blocks });
    const strict: unknown[] = [];
    const app = appWith(named(ids), {
      pool: pool((request, technicianId) => {
        strict.push(request.rejectUnavailable);
        const base = { technicianId, serviceRequestId: requestId, evaluatedAt: NOW };
        const answers = [
          { ...base, outcome: 'ELIGIBLE' as const, blocks: [] },
          { ...base, ...refused('ZONE', 'AVAILABILITY') },
          // a tie to the household reads as the general reason
          { ...base, ...refused('OWN_HOUSEHOLD') },
          // not told, unreadable, no answer, and answers that are about something else
          { ...base, outcome: 'UNDETERMINED' as const, blocks: [] },
          new Error('eligibility source unavailable'),
          new IndependenceUnavailable(),
          null,
          { ...base, serviceRequestId: randomUUID(), outcome: 'ELIGIBLE' as const, blocks: [] },
        ];
        const finding = answers[ids.indexOf(technicianId)];
        if (finding instanceof Error) return Promise.reject(finding);
        return Promise.resolve(
          finding === undefined || finding === null ? null : { finding, availability: [] },
        );
      }),
    });
    const answer = await list(app, { userId: STAFF, requestId });
    expect(answer).toEqual({
      technicians: (
        [
          ['YES', []],
          ['NO', ['ZONE', 'AVAILABILITY']],
          ['NO', ['POLICY']],
          ['UNKNOWN', []],
          ['UNKNOWN', []],
          ['UNKNOWN', []],
          ['UNKNOWN', []],
          ['UNKNOWN', []],
        ] as const
      ).map(([eligible_now, reason_codes], i) => ({
        technician_id: ids[i],
        company_name: `Company ${String(i + 1)}`,
        eligible_now,
        reason_codes,
      })),
      next_after: null,
      limit_reached: false,
    });
    // a source that is down must not read as a "no"
    expect(new Set(strict)).toEqual(new Set([true]));
  });

  test('G-FUL-002-2: a technician the reader is not independent of cannot be chosen, with a general reason; not known when that cannot be read', async () => {
    const requestId = await waiting();
    const colleague = world.technician();
    const other = world.technician();
    const member = randomUUID();
    world.parties.companiesOf.set(member, [world.companyOf(colleague.technicianId)]);
    const app = appWith(named([colleague.technicianId, other.technicianId]));
    const read = async (userId: string) =>
      (await list(app, { userId, requestId })).technicians.map((t) => [
        t.eligible_now,
        t.reason_codes,
      ]);
    expect(await read(member)).toEqual([
      ['NO', ['POLICY']],
      ['YES', []],
    ]);
    expect(await read(STAFF)).toEqual([
      ['YES', []],
      ['YES', []],
    ]);
    world.parties.down.add('organizationIdsOfUser');
    try {
      expect(await read(STAFF)).toEqual([
        ['UNKNOWN', []],
        ['UNKNOWN', []],
      ]);
    } finally {
      world.parties.down.clear();
    }
  });

  test('G-FUL-002-3: a reader of the household, or who made the request, can choose nobody; their homes and companies are read once for the page', async () => {
    const requestId = await waiting();
    const { propertyId, requesterUserId } = await world.loadRequest(requestId);
    const neighbour = randomUUID();
    world.parties.homesOf.set(neighbour, [propertyId]);
    const ids = Array.from({ length: 3 }, () => world.technician().technicianId);
    const app = appWith(named(ids));
    const read = async (userId: string) =>
      (await list(app, { userId, requestId })).technicians.map((t) => t.eligible_now);
    expect(await read(neighbour)).toEqual(['NO', 'NO', 'NO']);
    expect(await read(requesterUserId)).toEqual(['NO', 'NO', 'NO']);
    world.parties.asked.length = 0;
    expect(await read(STAFF)).toEqual(['YES', 'YES', 'YES']);
    const times = (fact: string) => world.parties.asked.filter((asked) => asked === fact).length;
    expect([times('propertyIdsOfUser'), times('organizationIdsOfUser')]).toEqual([1, 1]);
  });

  test('a slow check does not cost the page: when the time is up, that technician and the rest are not known', async () => {
    const requestId = await waiting();
    const ids: string[] = Array.from({ length: 4 }, () => world.technician().technicianId);
    const asked: string[] = [];
    const app = appWith(named(ids), {
      pool: pool((_request, technicianId) => {
        asked.push(technicianId);
        // the second one never answers
        if (technicianId === ids[1]) return new Promise(() => undefined);
        return Promise.resolve({
          finding: {
            technicianId,
            serviceRequestId: requestId,
            evaluatedAt: NOW,
            outcome: 'ELIGIBLE' as const,
            blocks: [],
          },
          availability: [],
        });
      }),
    });
    const answer = await list(app, { userId: STAFF, requestId });
    expect(answer.technicians.map((t) => [t.technician_id, t.eligible_now])).toEqual([
      [ids[0], 'YES'],
      [ids[1], 'UNKNOWN'],
      [ids[2], 'UNKNOWN'],
      [ids[3], 'UNKNOWN'],
    ]);
    // nobody else is asked about after that, and the page is on record as any other
    expect(asked).toEqual(ids.slice(0, 2));
    expect(await audited(requestId)).toHaveLength(1);
  });

  test('trade and area are those of the request, and the limit is fixed', async () => {
    const region = randomUUID();
    const requestId = await waiting({ serviceRegionId: region });
    const asked: unknown[] = [];
    const app = appWith({
      techniciansForArea: (...args) => {
        asked.push(args);
        return Promise.resolve(null);
      },
    });
    expect(await list(app, { userId: STAFF, requestId })).toEqual({
      technicians: [],
      next_after: null,
      limit_reached: false,
    });
    expect(asked).toEqual([
      [
        { tradeCode: 'PLUMBING', serviceRegionId: region, postalCode: '77406' },
        TECHNICIAN_LIST_LIMIT,
      ],
    ]);
  });

  test("short pages in Supply's order; the caller's own rows are on none; every page is on record, ids only", async () => {
    const requestId = await waiting();
    const me = world.technician();
    const mySecond = world.addRow(me.userId);
    const others: string[] = Array.from({ length: TECHNICIAN_PAGE + 3 }, () => randomUUID());
    const all = [me.technicianId, ...others.slice(0, 4), mySecond, ...others.slice(4)];
    const app = appWith(named(all, true));
    const page = (after?: string) => list(app, { userId: me.userId, requestId, after });
    const first = await page();
    expect(first.technicians.map((t) => t.technician_id)).toEqual(others.slice(0, TECHNICIAN_PAGE));
    expect(first.next_after).toBe(others[TECHNICIAN_PAGE - 1]);
    expect(first.limit_reached).toBe(true);
    const second = await page(first.next_after ?? '');
    expect(second.technicians.map((t) => t.technician_id)).toEqual(others.slice(TECHNICIAN_PAGE));
    expect(second.next_after).toBeNull();
    const rows = await audited(requestId, me.userId);
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain('Company');
    for (const [answer, after] of [
      [first, null],
      [second, first.next_after],
    ] as const) {
      expect(rows).toContainEqual(
        expect.objectContaining({
          actor_type: 'user',
          actor_id: me.userId,
          after_summary: {
            rows: answer.technicians.length,
            after,
            technician_ids: answer.technicians.map((t) => t.technician_id),
          },
        }),
      );
    }
    // a cursor that is not on the list, the caller's own row included, is no cursor
    for (const after of [randomUUID(), me.technicianId, 'not-an-id']) {
      expect((await appRejection(page(after))).code).toBe('FULFILLMENT_REQUEST_INVALID');
    }
    expect(await audited(requestId, me.userId)).toHaveLength(2);
  });

  test('a page that cannot be put on record is not shown', async () => {
    const requestId = await waiting();
    const app = appWith(named([randomUUID()]));
    // outside a request there is nothing to record the read under, so the audit row fails
    await expect(
      app.queries.listTechniciansForRequest({ userId: STAFF, requestId }),
    ).rejects.toThrow('recordAuditEvent');
  });

  test('any other state is answered like an unknown request, before anybody is looked up', async () => {
    const offering = (await world.seedOffering([], { offers: false })).requestId;
    const assigned = (await world.seedAssigned(randomUUID())).requestId;
    const app = appWith({
      techniciansForArea: () => {
        throw new Error('nobody may be looked up');
      },
    });
    const refusals = [];
    for (const requestId of [randomUUID(), offering, assigned]) {
      const error = await appRejection(list(app, { userId: STAFF, requestId }));
      refusals.push([error.code, error.message, error.details ?? null]);
      expect(await audited(requestId)).toEqual([]);
    }
    expect(refusals[0]?.[0]).toBe('FULFILLMENT_SERVICE_REQUEST_NOT_FOUND');
    expect(refusals[1]).toEqual(refusals[0]);
    expect(refusals[2]).toEqual(refusals[0]);
  });

  test('a request somebody was assigned to meanwhile shows nobody', async () => {
    const requestId = await waiting();
    const next = world.technician();
    const app = appWith({
      techniciansForArea: async () => {
        await world.inTx((tx) =>
          world.build().app.commands.assignTechnician(tx, {
            actor: world.user(STAFF),
            operationId: randomUUID(),
            requestId,
            assigneeTechnicianId: next.technicianId,
          }),
        );
        return { technicians: [{ technicianId: randomUUID(), companyName: 'Late' }], more: false };
      },
    });
    const error = await appRejection(list(app, { userId: STAFF, requestId }));
    expect(error.code).toBe('FULFILLMENT_SERVICE_REQUEST_NOT_FOUND');
    expect(await audited(requestId)).toEqual([]);
  });

  test('a source that cannot be read is unavailable, never an empty list; a request without an area is refused as the assign refuses it', async () => {
    const requestId = await waiting();
    const read = (app: ReturnType<typeof appWith>, id = requestId) =>
      appRejection(list(app, { userId: STAFF, requestId: id }));
    const down = { techniciansForArea: () => Promise.reject(new Error('down')) };
    expect((await read(appWith(undefined))).code).toBe('FULFILLMENT_PORT_UNAVAILABLE');
    expect((await read(appWith(down))).code).toBe('FULFILLMENT_PORT_UNAVAILABLE');
    // the caller's own rows cannot be read, so they cannot be left out
    world.hooks.identity = () => Promise.reject(new Error('down'));
    try {
      expect((await read(appWith(named([randomUUID()])))).code).toBe(
        'FULFILLMENT_PORT_UNAVAILABLE',
      );
    } finally {
      world.hooks.identity = undefined;
    }
    const noArea = await waiting({ scope: null });
    expect((await read(appWith(named([randomUUID()])), noArea)).code).toBe(
      'FULFILLMENT_ELIGIBILITY_UNDETERMINED',
    );
    expect(await audited(requestId)).toEqual([]);
  });
});
