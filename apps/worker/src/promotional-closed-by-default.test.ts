import { readFileSync } from 'node:fs';

import { PROMOTIONAL_SWITCH_ON } from '@fixora/domain-engagement/application';
import { APP_ENVIRONMENTS, type AppEnvironment, loadServerConfig } from '@fixora/platform-config';
import { describe, expect, test } from 'vitest';

import {
  engagementPromotionalModeFrom,
  engagementPromotionalSection,
} from './engagement-promotional-config.js';
import { workerFixtureModeFrom, workerFixturesSection } from './fixture-config.js';

/**
 * FIX-VS-011 acceptance box 3: no real person receives a promotional message unless OD-W9-03 and
 * OD-W9-22 allow it. The other suites hold each lock on its own; this one holds them together, for
 * every environment there is and for the variables each environment is really given
 * (`deploy/railway/<environment>.json`). A new environment without a manifest fails here.
 *
 * It is meant to fail on the day a switch is turned on: that change is the owner's and counsel's, and
 * whoever makes it changes this file in the same review.
 */
interface Service {
  readonly name: string;
  readonly variables?: Readonly<Record<string, string>>;
  readonly sealedVariables?: readonly string[];
  readonly deploy?: { readonly startCommand?: string | null };
}
const servicesOf = (environment: AppEnvironment): readonly Service[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../../../deploy/railway/${environment}.json`, import.meta.url), 'utf8'),
    ) as { readonly services: readonly Service[] }
  ).services;

/** Every variable that could open a promotional send, by the sections that declare them. */
const OPENING_KEYS = [
  ...Object.keys(engagementPromotionalSection.fields),
  ...Object.keys(workerFixturesSection.fields),
];

const REGION = '5c6d7e8f-1a2b-4c3d-8e4f-000000000001';
const FIXTURES_ON = {
  WORKER_FIXTURE_COMPOSITION: 'true',
  WORKER_FIXTURE_AUDIENCE: JSON.stringify({
    [REGION]: [
      {
        userId: '5c6d7e8f-1a2b-4c3d-8e4f-0000000000a1',
        propertyId: '5c6d7e8f-1a2b-4c3d-8e4f-0000000000b1',
      },
    ],
  }),
  WORKER_FIXTURE_WATERMARK: '2026-12-03T09:00:00.000Z',
};

/** What a worker started with these variables may do: refused at start, or its mode and composition. */
function startOf(environment: AppEnvironment, variables: Readonly<Record<string, string>>): string {
  try {
    const { config } = loadServerConfig({
      source: {
        ...variables,
        APP_ENV: environment,
        NODE_ENV: 'test',
        SERVICE_NAME: 'fixora-worker',
        SERVICE_VERSION: 'test',
      },
      sections: [engagementPromotionalSection, workerFixturesSection],
    });
    const mode = engagementPromotionalModeFrom(config.engagement_promotional, environment);
    const fixtures = workerFixtureModeFrom(config.worker_fixtures, environment, mode);
    return `${mode}${fixtures.on ? ' with fixtures' : ''}`;
  } catch {
    return 'refused';
  }
}

describe('FIX-VS-011 box 3: promotional messages are closed by default in every environment', () => {
  test('no switch-on is recorded (OD-W9-03, OD-W9-22)', () => {
    expect(PROMOTIONAL_SWITCH_ON).toBeNull();
  });

  test.each(APP_ENVIRONMENTS)(
    '%s: no service is given a variable that opens a promotional send, so its worker starts OFF without fixtures',
    (environment) => {
      expect(OPENING_KEYS).toContain('ENGAGEMENT_PROMOTIONAL_DELIVERY');
      expect(OPENING_KEYS).toContain('WORKER_FIXTURE_COMPOSITION');
      const services = servicesOf(environment);
      for (const service of services) {
        const given = [...Object.keys(service.variables ?? {}), ...(service.sealedVariables ?? [])];
        expect(
          given.filter((key) => OPENING_KEYS.includes(key)),
          service.name,
        ).toEqual([]);
        for (const key of OPENING_KEYS)
          expect(service.deploy?.startCommand ?? '', service.name).not.toContain(key);
      }
      const worker = services.find((service) => service.name === 'fixora-worker');
      expect(worker?.variables?.APP_ENV).toBe(environment);
      expect(startOf(environment, worker?.variables ?? {})).toBe('OFF');
    },
  );

  test('whatever is set, no environment starts LIVE, and production starts OFF or not at all', () => {
    const table = Object.fromEntries(
      APP_ENVIRONMENTS.map((environment) => [
        environment,
        Object.fromEntries(
          ['off', 'test', 'live'].flatMap((delivery) => [
            [delivery, startOf(environment, { ENGAGEMENT_PROMOTIONAL_DELIVERY: delivery })],
            [
              `${delivery} + fixtures`,
              startOf(environment, { ENGAGEMENT_PROMOTIONAL_DELIVERY: delivery, ...FIXTURES_ON }),
            ],
          ]),
        ),
      ]),
    );
    const outsideProduction = {
      off: 'OFF',
      'off + fixtures': 'refused',
      // the full recheck runs, and with no policy version it refuses (vs-011 suite, test 12b)
      test: 'TEST',
      // the named list of synthetic people of docs/runbooks/worker-fixture-composition.md, only
      'test + fixtures': 'TEST with fixtures',
      live: 'refused',
      'live + fixtures': 'refused',
    };
    expect(table).toEqual({
      development: outsideProduction,
      staging: outsideProduction,
      production: {
        off: 'OFF',
        'off + fixtures': 'refused',
        test: 'refused',
        'test + fixtures': 'refused',
        live: 'refused',
        'live + fixtures': 'refused',
      },
    });
  });
});
