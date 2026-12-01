import { INSERT_AUDIT_EVENT_SQL } from '@fixora/platform-audit';
import type { QueryParam, Transaction } from '@fixora/platform-database';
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
  RecordedPropertyMarket,
  ServiceRegionRecord,
} from '../../infrastructure/repositories/geography-repository.js';
import { createCommandRuntime } from './command-support.js';
import {
  PROPERTY_MARKET_RECORD_ACTION,
  updateServiceRegionCoverage,
} from './geography-commands.js';

/**
 * The 2026-11-26 amendment of FIX-HOME-006 D2 (plan `home-market-after-coverage-change-plan.md`
 * M1, M3, M4) with a recording repository: the coverage command records the markets of the homes
 * its list now covers after the coverage write and the region's audit row, audits each one with
 * identifiers only, and appends no event. The PostgreSQL behaviour is in the API and repository
 * integration suites.
 */
const ADMIN = '0b8c0b1e-6c2a-4c55-9a43-5f1f8b0a8a11';
const MARKET = 'acd061c7-60c3-4619-b6e2-c138cbb34abe';
const REGION = 'd5dbcb85-f2c8-48f4-a1b0-90deb6f2d8fd';
const HOMES = ['1f0e8d4c-3b2a-4c19-8e07-6d5c4b3a2918', '2a1b0c9d-8e7f-4a6b-9c5d-4e3f2a1b0c9d'];
const actor = { type: 'user', userId: ADMIN } as const;
/** The geography commands publish no event, so an append here is a failure. */
const NO_OUTBOX = {
  append: () => Promise.reject(new Error('a geography command appended an event')),
} as unknown as Outbox;

function region(version: number, coverageVersion: number): ServiceRegionRecord {
  return {
    id: REGION,
    marketId: MARKET,
    displayName: 'Placeholder service region',
    status: 'OPEN',
    coverageVersion,
    version,
    updatedAt: new Date(0),
  };
}

function harness(recorded: readonly RecordedPropertyMarket[]) {
  const calls: string[] = [];
  const audits: QueryParam[][] = [];
  const tx = {
    query: (sql: string, params: QueryParam[]) => {
      if (sql !== INSERT_AUDIT_EVENT_SQL) {
        return Promise.reject(new Error('no statement expected outside the fake repository'));
      }
      calls.push(`audit:${typeof params[2] === 'string' ? params[2] : '?'}`);
      audits.push(params);
      return Promise.resolve({
        rows: [{ audit_id: '9d1a7b8c-2e3f-4a5b-8c6d-7e8f9a0b1c2d' }],
        rowCount: 1,
      });
    },
  } as unknown as Transaction;
  const geography = {
    lockServiceRegion: () => {
      calls.push('lock');
      return Promise.resolve(region(3, 1));
    },
    regionPostalCodes: () => Promise.resolve(['99901']),
    replaceCoverage: () => {
      calls.push('replace');
      return Promise.resolve(region(4, 2));
    },
    recordCoveredPropertyMarkets: (_tx: Transaction, id: string) => {
      calls.push(`record:${id}`);
      return Promise.resolve(recorded);
    },
  } as unknown as GeographyRepository;
  const runtime = createCommandRuntime({
    repository: { loadProperty: () => Promise.resolve(undefined) } as never,
    outbox: NO_OUTBOX,
    geography,
    logger: createLogger({
      identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
      sink: createMemorySink(),
    }),
    telemetry: NOOP_TELEMETRY,
  });
  const run = () =>
    runWithContext({ correlation_id: crypto.randomUUID(), request_id: crypto.randomUUID() }, () =>
      updateServiceRegionCoverage(runtime, tx, {
        actor,
        id: REGION,
        body: { expected_version: 3, postal_codes: ['99901'] },
      }),
    );
  return { calls, audits, run };
}

describe('UpdateServiceRegionCoverage records the market of the homes it now covers (amendment of 2026-11-26)', () => {
  test('after the coverage write and the region audit row, one audit row per recorded home, identifiers only', async () => {
    const h = harness(HOMES.map((propertyId) => ({ propertyId, marketId: MARKET })));
    const result = await h.run();
    expect(result.outcome).toBe('changed');
    expect(h.calls).toEqual([
      'lock',
      'replace',
      'audit:home.service_region.coverage.replace',
      `record:${REGION}`,
      `audit:${PROPERTY_MARKET_RECORD_ACTION}`,
      `audit:${PROPERTY_MARKET_RECORD_ACTION}`,
    ]);
    const homes = h.audits.filter((params) => params[2] === PROPERTY_MARKET_RECORD_ACTION);
    // the summaries are JSON parameters: read their serialised text
    const plain = (value: QueryParam): unknown =>
      typeof value === 'object' && value !== null && 'text' in value
        ? JSON.parse(String((value as { text: unknown }).text))
        : value;
    expect(homes.map((params) => params.slice(0, 7).map(plain))).toEqual(
      HOMES.map((propertyId) => [
        'user',
        ADMIN,
        PROPERTY_MARKET_RECORD_ACTION,
        'property',
        propertyId,
        { market_id: null },
        { market_id: MARKET, service_region_id: REGION, coverage_version: 2 },
      ]),
    );
    // as a value of its own: a random UUID among the parameters can hold these digits by chance
    expect(JSON.stringify(h.audits.map((params) => params.map(plain)))).not.toMatch(
      /(?<![0-9a-f-])99901(?![0-9a-f-])/i,
    );
  });

  test('no home to record: only the region audit row', async () => {
    const h = harness([]);
    await h.run();
    expect(h.calls.filter((call) => call.startsWith('audit:'))).toEqual([
      'audit:home.service_region.coverage.replace',
    ]);
  });
});
