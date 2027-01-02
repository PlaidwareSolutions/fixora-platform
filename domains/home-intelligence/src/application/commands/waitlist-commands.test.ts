import { INSERT_AUDIT_EVENT_SQL } from '@fixora/platform-audit';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import type { Outbox } from '@fixora/platform-outbox';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import type {
  GeographyRepository,
  WaitlistEntryRecord,
} from '../../infrastructure/repositories/geography-repository.js';
import { createStaticWaitlistConsent } from '../ports/waitlist-consent.js';
import { createCommandRuntime } from './command-support.js';
import { joinWaitlist, leaveWaitlist, removeUserWaitlistEntries } from './waitlist-commands.js';

/**
 * FIX-HOME-006 D10 with the consumer's fake port and a recording repository: the order of
 * `JoinWaitlist` (body and ZIP, then the consent, then coverage, then the entry), fail-closed consent,
 * no write on any refusal, and the removal path's actor rule. The PostgreSQL behaviour is in the API
 * suites.
 */
const USER = '0b8c0b1e-6c2a-4c55-9a43-5f1f8b0a8a11';
const MARKET = 'acd061c7-60c3-4619-b6e2-c138cbb34abe';
const actor = { type: 'user', userId: USER } as const;
/** FIX-HOME-004: the waitlist commands publish no event, so an append here is a failure. */
const NO_OUTBOX = {
  append: () => Promise.reject(new Error('a waitlist command appended an event')),
} as unknown as Outbox;
/** Accepts the audit insert only; any other statement is a failure of the fake repository. */
const tx = {
  query: (sql: string) =>
    sql === INSERT_AUDIT_EVENT_SQL
      ? Promise.resolve({
          rows: [{ audit_id: '9d1a7b8c-2e3f-4a5b-8c6d-7e8f9a0b1c2d' }],
          rowCount: 1,
        })
      : Promise.reject(new Error('no statement expected outside the fake repository')),
} as unknown as Transaction;

function harness(options: { served?: boolean; existing?: boolean } = {}) {
  const calls: string[] = [];
  const entry: WaitlistEntryRecord = {
    id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
    userId: USER,
    postalCode: '99901',
    marketId: MARKET,
    createdAt: new Date(0),
  };
  const geography = {
    findCoverage: () => {
      calls.push('coverage');
      return Promise.resolve(
        options.served === undefined
          ? undefined
          : {
              market: { id: MARKET },
              region: { status: options.served ? 'OPEN' : 'CLOSED' },
            },
      );
    },
    findWaitlistEntry: () => {
      calls.push('find');
      return Promise.resolve(options.existing === true ? entry : undefined);
    },
    renewWaitlistEntry: () => Promise.resolve(undefined),
    insertWaitlistEntry: () => {
      calls.push('insert');
      return Promise.resolve({ entry, created: true });
    },
    lockWaitlistEntry: () => {
      calls.push('lock');
      return Promise.resolve(undefined);
    },
    listWaitlistEntries: () => Promise.resolve([]),
    deleteWaitlistEntries: () => Promise.resolve(0),
  } as unknown as GeographyRepository;
  const consent = createStaticWaitlistConsent();
  const runtime = createCommandRuntime({
    repository: { loadProperty: () => Promise.resolve(undefined) } as never,
    outbox: NO_OUTBOX,
    geography,
    waitlistConsent: consent,
    logger: createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    }),
    telemetry: NOOP_TELEMETRY,
  });
  return { calls, consent, runtime };
}

const codeOf = async (promise: Promise<unknown>): Promise<string | undefined> => {
  try {
    await promise;
  } catch (error) {
    return isAppError(error) ? error.code : (error as Error).name;
  }
  return undefined;
};

describe('JoinWaitlist (FIX-HOME-006 D10)', () => {
  test('an invalid ZIP or an unknown field is refused before the consent is read', async () => {
    const h = harness();
    for (const body of [{ postal_code: '9990' }, { postal_code: '99901', name: 'x' }, undefined]) {
      expect(await codeOf(joinWaitlist(h.runtime, tx, { actor, body }))).toBe(
        'HOME_REQUEST_INVALID',
      );
    }
    expect(h.consent.reads).toBe(0);
    expect(h.calls).toEqual([]);
  });

  test('consent not granted, failing or unknown: refused before any read or write', async () => {
    const h = harness();
    expect(
      await codeOf(joinWaitlist(h.runtime, tx, { actor, body: { postal_code: '99901' } })),
    ).toBe('HOME_WAITLIST_CONSENT_REQUIRED');
    h.consent.fail(new Error('down'));
    expect(
      await codeOf(joinWaitlist(h.runtime, tx, { actor, body: { postal_code: '99901' } })),
    ).toBe('HOME_WAITLIST_CONSENT_UNAVAILABLE');
    expect(h.calls).toEqual([]);
    const without = createCommandRuntime({
      repository: { loadProperty: () => Promise.resolve(undefined) } as never,
      outbox: NO_OUTBOX,
      logger: createLogger({
        identity: { service_name: 'x', service_version: 'x', environment: 'development' },
        sink: createMemorySink(),
      }),
      telemetry: NOOP_TELEMETRY,
    });
    expect(await codeOf(joinWaitlist(without, tx, { actor, body: { postal_code: '99901' } }))).toBe(
      'HOME_WAITLIST_CONSENT_UNAVAILABLE',
    );
  });

  test('the existing entry is looked up first and returned even if the ZIP is served today (R3); a new join of a served ZIP is refused; otherwise one is inserted', async () => {
    // R3: a repeat join after the region opened returns the entry, never HOME_WAITLIST_AREA_SERVED
    const existing = harness({ served: true, existing: true });
    existing.consent.grant(USER);
    const again = await joinWaitlist(existing.runtime, tx, {
      actor,
      body: { postal_code: '99901-1234' },
    });
    expect(again.outcome).toBe('unchanged');
    expect(existing.calls).toEqual(['find']);
    // R1: identifiers only, never the ZIP
    expect(Object.keys(again.data).sort()).toEqual([
      'created_at',
      'market_id',
      'waitlist_entry_id',
    ]);
    const served = harness({ served: true });
    served.consent.grant(USER);
    expect(
      await codeOf(joinWaitlist(served.runtime, tx, { actor, body: { postal_code: '99901' } })),
    ).toBe('HOME_WAITLIST_AREA_SERVED');
    expect(served.calls).toEqual(['find', 'coverage']);
    const fresh = harness({ served: false });
    fresh.consent.grant(USER);
    const created = await runWithContext(
      { correlation_id: 'unit-correlation', request_id: 'unit-request' },
      () => joinWaitlist(fresh.runtime, tx, { actor, body: { postal_code: '99901' } }),
    );
    expect(created.outcome).toBe('created');
    expect(fresh.calls).toEqual(['find', 'coverage', 'insert']);
  });
});

describe('LeaveWaitlist and RemoveUserWaitlistEntries (FIX-HOME-006 D10)', () => {
  test("an entry that is not the actor's is not found; the consent is never read", async () => {
    const h = harness();
    expect(
      await codeOf(
        leaveWaitlist(h.runtime, tx, { actor, entryId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' }),
      ),
    ).toBe('HOME_WAITLIST_ENTRY_NOT_FOUND');
    expect(h.consent.reads).toBe(0);
  });

  test('another user, an unregistered system actor or an unnamed one is refused before any statement', async () => {
    const h = harness();
    for (const candidate of [
      { type: 'user', userId: '1b4e28ba-2fa1-41d2-883f-0016d3cca427' },
      { type: 'system', id: '1b4e28ba-2fa1-41d2-883f-0016d3cca427' },
      { type: 'system', id: '3f11deb8-70c5-46aa-8167-64685a2bc44b' }, // the anonymous actor
      { type: 'anonymous', id: '3f11deb8-70c5-46aa-8167-64685a2bc44b' },
    ]) {
      expect(
        await codeOf(
          removeUserWaitlistEntries(h.runtime, tx, { actor: candidate as never, userId: USER }),
        ),
      ).toBe('TypeError');
    }
  });
});
