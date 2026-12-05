import { ConfigError, loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import { createEngagementPromotionalFixture } from './engagement-fixture.js';
import {
  FIXTURE_NAMES,
  fixtureList,
  workerFixtureModeFrom,
  workerFixturesSection,
} from './fixture-config.js';
import { createGrowthFixtures } from './growth-fixtures.js';

const BASE = {
  APP_ENV: 'staging',
  NODE_ENV: 'test',
  SERVICE_NAME: 'fixora-worker',
  SERVICE_VERSION: 'test',
};
const load = (source: Record<string, string>) =>
  loadServerConfig({ source: { ...BASE, ...source }, sections: [workerFixturesSection] }).config
    .worker_fixtures;

const REGION = '5c6d7e8f-1a2b-4c3d-8e4f-000000000001';
const USER_A = '5c6d7e8f-1a2b-4c3d-8e4f-0000000000a1';
const USER_B = '5c6d7e8f-1a2b-4c3d-8e4f-0000000000a2';
const PROPERTY_A = '5c6d7e8f-1a2b-4c3d-8e4f-0000000000b1';
const PROPERTY_B = '5c6d7e8f-1a2b-4c3d-8e4f-0000000000b2';
const AUDIENCE = JSON.stringify({
  [REGION]: [
    { userId: USER_A, propertyId: PROPERTY_A },
    { userId: USER_B, propertyId: PROPERTY_B },
  ],
});
const ON = {
  WORKER_FIXTURE_COMPOSITION: 'true',
  WORKER_FIXTURE_AUDIENCE: AUDIENCE,
  WORKER_FIXTURE_WATERMARK: '2026-12-03T09:00:00.000Z',
};

describe('FIX-PLAT-011: the fixture switch', () => {
  test('off by default in every environment: the deployed composition, unchanged', () => {
    for (const env of ['development', 'staging', 'production'] as const) {
      expect(workerFixtureModeFrom(load({}), env, 'OFF')).toEqual({ on: false });
      expect(
        workerFixtureModeFrom(load({ WORKER_FIXTURE_COMPOSITION: 'false' }), env, 'OFF'),
      ).toEqual({ on: false });
    }
  });

  test('production refuses it, naming the key and never a value; the test fails if the refusal is removed', () => {
    for (const delivery of ['OFF', 'TEST', 'LIVE']) {
      const error = (() => {
        try {
          workerFixtureModeFrom(load(ON), 'production', delivery);
        } catch (e) {
          return e;
        }
        return undefined;
      })();
      expect(error).toBeInstanceOf(ConfigError);
      const findings = (error as ConfigError).findings;
      expect(findings.map((f) => f.key)).toEqual(['WORKER_FIXTURE_COMPOSITION']);
      expect(JSON.stringify(findings)).not.toContain(USER_A);
    }
  });

  test('outside production it needs the promotional delivery mode test, an audience and a watermark', () => {
    expect(() => workerFixtureModeFrom(load(ON), 'staging', 'OFF')).toThrow(ConfigError);
    expect(() => workerFixtureModeFrom(load(ON), 'staging', 'LIVE')).toThrow(ConfigError);
    const noAudience = { ...ON, WORKER_FIXTURE_AUDIENCE: undefined } as unknown as Record<
      string,
      string
    >;
    delete noAudience.WORKER_FIXTURE_AUDIENCE;
    expect(() => workerFixtureModeFrom(load(noAudience), 'staging', 'TEST')).toThrow(ConfigError);
    const noWatermark = { ...ON } as Record<string, string>;
    delete noWatermark.WORKER_FIXTURE_WATERMARK;
    expect(() => workerFixtureModeFrom(load(noWatermark), 'staging', 'TEST')).toThrow(ConfigError);
    for (const bad of [
      'yesterday',
      '1',
      '2026',
      '12/01/2026',
      '2026-12-03',
      '2026-12-03T09:00:00',
    ]) {
      expect(() =>
        workerFixtureModeFrom(load({ ...ON, WORKER_FIXTURE_WATERMARK: bad }), 'staging', 'TEST'),
      ).toThrow(ConfigError);
    }
    expect(
      workerFixtureModeFrom(
        load({ ...ON, WORKER_FIXTURE_WATERMARK: '2026-12-03T09:00:00+00:00' }),
        'staging',
        'TEST',
      ).on,
    ).toBe(true);
    const mode = workerFixtureModeFrom(load(ON), 'development', 'TEST');
    expect(mode.on).toBe(true);
    if (mode.on) {
      expect(mode.watermark.toISOString()).toBe('2026-12-03T09:00:00.000Z');
      expect(mode.audience.get(REGION)).toHaveLength(2);
    }
  });

  test.each([
    ['not JSON', '{'],
    ['an array', '[]'],
    ['a region that is not a uuid', JSON.stringify({ 'region-1': [] })],
    ['a homeowner without a property', JSON.stringify({ [REGION]: [{ userId: USER_A }] })],
    [
      'one property twice',
      JSON.stringify({
        [REGION]: [
          { userId: USER_A, propertyId: PROPERTY_A },
          { userId: USER_B, propertyId: PROPERTY_A },
        ],
      }),
    ],
  ])('a malformed audience (%s) is refused before anything opens', (_label, audience) => {
    expect(() =>
      workerFixtureModeFrom(load({ ...ON, WORKER_FIXTURE_AUDIENCE: audience }), 'staging', 'TEST'),
    ).toThrow(ConfigError);
  });
});

describe('FIX-PLAT-011: the fixtures', () => {
  test('every fixture is named *.fixture-* and the start log lists each one', () => {
    for (const name of fixtureList()) expect(name).toMatch(/^[a-z0-9]+\.fixture-[a-z0-9-]+$/);
    expect(fixtureList()).toEqual(Object.values(FIXTURE_NAMES));
    expect(new Set(fixtureList()).size).toBe(fixtureList().length);
  });

  test('no fixture is declared under a real policy name', () => {
    const growth = createGrowthFixtures(new Map());
    expect(growth.consentFreshness.policyName).not.toBe('growth.promotional-frequency');
    expect(FIXTURE_NAMES.frequency).not.toMatch(/^growth\.|^engagement\./);
  });

  test('the candidate source pages the configured region and knows no other', async () => {
    const mode = workerFixtureModeFrom(load(ON), 'staging', 'TEST');
    if (!mode.on) throw new Error('off');
    const { audienceCandidates, region } = createGrowthFixtures(mode.audience);
    const first = await audienceCandidates.listCandidates({
      serviceRegionId: REGION,
      after: null,
      limit: 1,
    });
    expect(first).toEqual({ candidates: [{ userId: USER_A, propertyId: PROPERTY_A }], next: '1' });
    const second = await audienceCandidates.listCandidates({
      serviceRegionId: REGION,
      after: first.next,
      limit: 1,
    });
    expect(second).toEqual({
      candidates: [{ userId: USER_B, propertyId: PROPERTY_B }],
      next: null,
    });
    expect(
      await audienceCandidates.listCandidates({
        serviceRegionId: '5c6d7e8f-1a2b-4c3d-8e4f-0000000000ff',
        after: null,
        limit: 10,
      }),
    ).toEqual({ candidates: [], next: null });
    expect(await region.readPropertyRegion(PROPERTY_A)).toEqual({
      serviceRegionId: REGION,
      regionOpen: true,
      archived: false,
    });
    // a property outside the fixture is unknown, which suppresses (Growth section 17)
    expect(await region.readPropertyRegion('5c6d7e8f-1a2b-4c3d-8e4f-0000000000ee')).toBeUndefined();
  });

  test('the policy answers carry the fixture name and a PERMIT decision', async () => {
    const growth = createGrowthFixtures(new Map());
    const answer = await growth.frequency.evaluateFrequency({
      subject: { type: 'campaign_recipient', id: USER_A },
      operationId: USER_B,
      actor: { type: 'system', id: USER_B },
    });
    expect(answer).toMatchObject({
      kind: 'DECIDED',
      decision: 'PERMIT',
      policyName: FIXTURE_NAMES.frequency,
      policyVersion: 1,
    });
    const at = new Date('2026-12-03T10:00:00.000Z');
    const policy = createEngagementPromotionalFixture(() => at);
    expect(
      await policy.evaluate({ userId: USER_A, channel: 'IN_APP', notificationId: USER_B }),
    ).toEqual({
      policyName: FIXTURE_NAMES.frequency,
      policyVersion: 1,
      decision: 'PERMIT',
      reasonCodes: [],
      evaluatedAt: at,
    });
  });
});
