import { readFileSync } from 'node:fs';

import { AppError, defineError } from '@fixora/platform-errors';
import { POLICY_UNRESOLVED } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import {
  createFrequencyPolicyAdapter,
  createMarketingContactAdapter,
  createPropertyRegionAdapter,
} from './growth.js';

/**
 * FIX-GROW-002 plan D-10 to D-12: the composition-root adapters of Growth's ports classify only the
 * answers they name and pass every other failure on (Growth reads it as unknown and suppresses).
 */
const REGION = '5a1d3c2e-0b4f-4e6a-8c7d-000000000001';
const request = {
  subject: { type: 'campaign_recipient' as const, id: '11111111-1111-4111-8111-111111111111' },
  operationId: '22222222-2222-4222-8222-222222222222',
  actor: { type: 'system' as const, id: '33333333-3333-4333-8333-333333333333' },
};
const NOT_DECLARED = defineError({
  code: 'POLICY_NOT_DECLARED',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The policy was not found.',
  owner: 'FIX-RISK-003',
});

describe('the frequency policy adapter (OD-W9-05)', () => {
  test('an undeclared policy and no active version are UNDECIDED', async () => {
    for (const error of [
      new AppError(NOT_DECLARED),
      new AppError(POLICY_UNRESOLVED, { details: { basis: 'NO_ACTIVE_VERSION' } }),
    ]) {
      const adapter = createFrequencyPolicyAdapter({ evaluatePolicy: () => Promise.reject(error) });
      expect(await adapter.evaluateFrequency(request)).toEqual({ kind: 'UNDECIDED' });
    }
  });

  test('allow permits and deny denies, with the version number; review and faults reject', async () => {
    const answer = (outcome: 'allow' | 'deny' | 'review') =>
      createFrequencyPolicyAdapter({
        evaluatePolicy: (r) => {
          expect(r).toMatchObject({ policyName: 'growth.promotional-frequency', ...request });
          return Promise.resolve({
            decisionId: '44444444-4444-4444-8444-444444444444',
            policyName: 'growth.promotional-frequency',
            policyVersion: 'v3',
            outcome,
          });
        },
      }).evaluateFrequency(request);
    expect(await answer('allow')).toMatchObject({
      kind: 'DECIDED',
      decision: 'PERMIT',
      policyVersion: 3,
    });
    expect(await answer('deny')).toMatchObject({ kind: 'DECIDED', decision: 'DENY' });
    await expect(answer('review')).rejects.toThrow();
    const fault = createFrequencyPolicyAdapter({
      evaluatePolicy: () =>
        Promise.reject(new AppError(POLICY_UNRESOLVED, { details: { basis: 'RESOLUTION_FAULT' } })),
    });
    await expect(fault.evaluateFrequency(request)).rejects.toThrow();
  });
});

describe('the property region adapter', () => {
  const sources = (status: string, regionStatus: string | undefined) => ({
    getProperty: () => Promise.resolve({ status, geography: { service_region_id: REGION } }),
    listServiceRegions: () =>
      Promise.resolve(regionStatus === undefined ? [] : [{ id: REGION, status: regionStatus }]),
  });

  test('open only when Home Intelligence lists the region OPEN; archived is read from the status', async () => {
    expect(
      await createPropertyRegionAdapter(sources('ACTIVE', 'OPEN')).readPropertyRegion('p'),
    ).toEqual({
      serviceRegionId: REGION,
      regionOpen: true,
      archived: false,
    });
    expect(
      await createPropertyRegionAdapter(sources('ACTIVE', 'CLOSED')).readPropertyRegion('p'),
    ).toMatchObject({ regionOpen: false });
    expect(
      await createPropertyRegionAdapter(sources('ACTIVE', undefined)).readPropertyRegion('p'),
    ).toMatchObject({ regionOpen: false });
    expect(
      await createPropertyRegionAdapter(sources('ARCHIVED', 'OPEN')).readPropertyRegion('p'),
    ).toMatchObject({ archived: true });
  });

  test('an unknown property is undefined; another failure rejects', async () => {
    const notFound = defineError({
      code: 'HOME_PROPERTY_NOT_FOUND',
      category: 'NOT_FOUND',
      status: 404,
      retryable: false,
      message: 'The property was not found.',
      owner: 'FIX-HOME-002',
    });
    const missing = createPropertyRegionAdapter({
      getProperty: () => Promise.reject(new AppError(notFound)),
      listServiceRegions: () => Promise.resolve([]),
    });
    expect(await missing.readPropertyRegion('p')).toBeUndefined();
    const down = createPropertyRegionAdapter({
      getProperty: () => Promise.reject(new Error('down')),
      listServiceRegions: () => Promise.resolve([]),
    });
    await expect(down.readPropertyRegion('p')).rejects.toThrow('down');
  });
});

describe('the marketing contact adapter', () => {
  test('asks for the marketing topic on the given channel', async () => {
    const asked: unknown[] = [];
    const adapter = createMarketingContactAdapter({
      getContactFacts: (userId, r) => {
        asked.push([userId, r]);
        return Promise.resolve({ consent: 'GRANTED', preference: 'ENABLED' });
      },
    });
    expect(await adapter.readMarketingContact('u', 'in_app')).toEqual({
      consent: 'GRANTED',
      preference: 'ENABLED',
    });
    expect(asked).toEqual([['u', { channel: 'in_app', topic: 'marketing' }]]);
  });

  test('the module imports no other domain but the Growth application entry', () => {
    const source = readFileSync(new URL('./growth.ts', import.meta.url), 'utf8');
    const domains = [...source.matchAll(/from '(@fixora\/domain-[^']+)'/g)].map((m) => m[1]);
    expect([...new Set(domains)]).toEqual(['@fixora/domain-growth/application']);
  });
});
