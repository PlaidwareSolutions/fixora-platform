import type {
  AudienceCandidate,
  AudienceCandidatesPort,
  FrequencyPolicyPort,
  PropertyRegionPort,
} from '@fixora/domain-growth/application';
import type { PromotionalContactPolicyPort } from '@fixora/domain-engagement/application';
import {
  type AppEnvironment,
  ConfigError,
  type SectionValues,
  defineSection,
  field,
} from '@fixora/platform-config';
import { randomUUID } from 'node:crypto';

const OWNER = 'FIX-PLAT-011';
const SECTION = 'worker_fixtures';

/**
 * The non-production fixture composition of `fixora-worker` (FIX-PLAT-011; gap G-VS-011-7 option A;
 * plan `docs/implementation/FIX-PLAT-011-plan.md`). On `main` the deployed worker cannot carry a
 * campaign to a delivered notice in any mode: no candidate source (G-GROW-004-2), no frequency policy
 * (OD-W9-05), no consent-read freshness bound (G-GROW-003-1), a refusing property-region read and an
 * Engagement promotional policy port that answers `null`. This module stands in for those inputs so
 * the FIX-VS-011 Part 2 Staging run can show a promotional notice to a synthetic homeowner.
 *
 * **It proves a fixture composition, not the product as deployed.** No founder, legal or commercial
 * value is set: frequency, quiet hours, consent freshness and the candidate source stay fixtures,
 * every one named `*.fixture-*`, none declared under a real policy name, and OD-W9-05, OD-W7-10,
 * G-GROW-003-1 and G-GROW-004-2 stay open. The switch is off unless set, and production refuses it
 * at start, before anything opens.
 */
export const FIXTURE_NAMES = Object.freeze({
  audienceCandidates: 'vs011.fixture-audience-candidates',
  propertyRegion: 'vs011.fixture-property-region',
  frequency: 'vs011.fixture-frequency',
  consentFreshness: 'vs011.fixture-consent-freshness',
  promotionalDeliveryTestMode: 'vs011.fixture-promotional-delivery-test-mode',
  redispatchWatermark: 'vs011.fixture-redispatch-watermark',
} as const);

export const workerFixturesSection = defineSection('worker_fixtures', {
  WORKER_FIXTURE_COMPOSITION: field
    .boolean({
      description:
        'Whether the worker composes the vs011.fixture-* inputs of the FIX-VS-011 Staging run (true) or the deployed composition (false, the default); refused as true in production',
      owner: OWNER,
    })
    .withDefault(false),
  WORKER_FIXTURE_AUDIENCE: field
    .string({
      description:
        'JSON object of the fixture audience: each key a service region id, each value a list of { "userId", "propertyId" } of synthetic homeowners; required while the fixture composition is on',
      owner: OWNER,
    })
    .optional(),
  WORKER_FIXTURE_WATERMARK: field
    .string({
      description:
        'The ISO 8601 instant the run starts: outbox rows published before it are never handed to the Growth or Engagement consumers by the redispatch sweep; required while the fixture composition is on',
      owner: OWNER,
    })
    .optional(),
});

export type WorkerFixturesConfig = SectionValues<typeof workerFixturesSection.fields>;

/** What the switch decided: nothing (the deployed composition) or the fixture inputs. */
export type FixtureMode =
  | { readonly on: false }
  | {
      readonly on: true;
      readonly audience: ReadonlyMap<string, readonly AudienceCandidate[]>;
      readonly watermark: Date;
    };

const refuse = (key: string, message: string): never => {
  throw new ConfigError([{ code: 'CONFIG_INVALID', section: SECTION, key, message, owner: OWNER }]);
};

/** An ISO 8601 instant with its time and zone: a lenient parse (`1`, `2026`) would make V-5 a no-op. */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function audienceFrom(raw: string | undefined): ReadonlyMap<string, readonly AudienceCandidate[]> {
  if (raw === undefined) {
    return refuse('WORKER_FIXTURE_AUDIENCE', 'is required while the fixture composition is on');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return refuse('WORKER_FIXTURE_AUDIENCE', 'is not JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return refuse('WORKER_FIXTURE_AUDIENCE', 'is not an object keyed by service region id');
  }
  const regions = new Map<string, readonly AudienceCandidate[]>();
  const seenProperties = new Set<string>();
  for (const [regionId, list] of Object.entries(parsed)) {
    if (!UUID.test(regionId) || !Array.isArray(list)) {
      return refuse('WORKER_FIXTURE_AUDIENCE', 'needs a uuid region key and a list of homeowners');
    }
    const people: AudienceCandidate[] = [];
    for (const item of list as unknown[]) {
      const entry = item as { userId?: unknown; propertyId?: unknown } | null;
      if (
        typeof entry !== 'object' ||
        entry === null ||
        typeof entry.userId !== 'string' ||
        !UUID.test(entry.userId) ||
        typeof entry.propertyId !== 'string' ||
        !UUID.test(entry.propertyId) ||
        seenProperties.has(entry.propertyId)
      ) {
        return refuse(
          'WORKER_FIXTURE_AUDIENCE',
          'every homeowner needs a uuid userId and a distinct uuid propertyId',
        );
      }
      seenProperties.add(entry.propertyId);
      people.push(Object.freeze({ userId: entry.userId, propertyId: entry.propertyId }));
    }
    regions.set(regionId, Object.freeze(people));
  }
  return regions;
}

/**
 * The fixture mode of the worker, or a `ConfigError` before anything opens: production refuses the
 * switch; the switch needs the promotional delivery mode `test` (the recheck then runs in test mode,
 * which production refuses too), a well-formed fixture audience and a watermark.
 */
export function workerFixtureModeFrom(
  config: WorkerFixturesConfig,
  environment: AppEnvironment,
  promotionalDelivery: string,
): FixtureMode {
  if (!config.WORKER_FIXTURE_COMPOSITION) return Object.freeze({ on: false });
  if (environment === 'production') {
    return refuse(
      'WORKER_FIXTURE_COMPOSITION',
      'the fixture composition is never composed in production (FIX-PLAT-011); leave it unset or false',
    );
  }
  if (promotionalDelivery !== 'TEST') {
    return refuse(
      'WORKER_FIXTURE_COMPOSITION',
      'needs ENGAGEMENT_PROMOTIONAL_DELIVERY=test: a fixture never reaches a real person',
    );
  }
  const audience = audienceFrom(config.WORKER_FIXTURE_AUDIENCE);
  const rawWatermark = config.WORKER_FIXTURE_WATERMARK;
  const watermark =
    rawWatermark === undefined || !ISO_INSTANT.test(rawWatermark)
      ? undefined
      : new Date(rawWatermark);
  if (watermark === undefined || Number.isNaN(watermark.getTime())) {
    return refuse('WORKER_FIXTURE_WATERMARK', 'is required and must be an ISO 8601 instant');
  }
  return Object.freeze({ on: true, audience, watermark });
}

/** The fixtures this composition stands in for, by name, in the order the start log lists them. */
export const fixtureList = (): readonly string[] => Object.freeze(Object.values(FIXTURE_NAMES));

export interface GrowthFixtures {
  readonly audienceCandidates: AudienceCandidatesPort;
  readonly region: PropertyRegionPort;
  readonly frequency: FrequencyPolicyPort;
  /** The consent-read freshness bound (`readConsentFreshness` shape). */
  readonly consentFreshness: {
    readonly policyName: string;
    readonly policyVersion: number;
    readonly maxReadAgeMs: number;
  };
}

/** The Growth side: a candidate source and property region over the configured audience, a frequency
 * answer that permits (the person's consent and preference are still read live), a freshness bound
 * long enough for one job run. */
export function createGrowthFixtures(
  audience: ReadonlyMap<string, readonly AudienceCandidate[]>,
): GrowthFixtures {
  const regionOfProperty = new Map<string, string>();
  for (const [regionId, people] of audience) {
    for (const person of people) {
      if (person.propertyId !== null) regionOfProperty.set(person.propertyId, regionId);
    }
  }
  return Object.freeze({
    audienceCandidates: Object.freeze({
      listCandidates: (request: {
        readonly serviceRegionId: string;
        readonly after: string | null;
        readonly limit: number;
      }) => {
        const all = audience.get(request.serviceRegionId) ?? [];
        const from = request.after === null ? 0 : Number(request.after);
        const page = all.slice(from, from + request.limit);
        const next = from + request.limit < all.length ? String(from + request.limit) : null;
        return Promise.resolve({ candidates: page, next });
      },
    }),
    region: Object.freeze({
      readPropertyRegion: (propertyId: string) => {
        const serviceRegionId = regionOfProperty.get(propertyId);
        return Promise.resolve(
          serviceRegionId === undefined
            ? undefined
            : { serviceRegionId, regionOpen: true, archived: false },
        );
      },
    }),
    frequency: Object.freeze({
      evaluateFrequency: () =>
        Promise.resolve({
          kind: 'DECIDED' as const,
          decision: 'PERMIT' as const,
          policyName: FIXTURE_NAMES.frequency,
          policyVersion: 1,
          decisionId: randomUUID(),
        }),
    }),
    consentFreshness: Object.freeze({
      policyName: FIXTURE_NAMES.consentFreshness,
      policyVersion: 1,
      maxReadAgeMs: 60_000,
    }),
  });
}

/** The Engagement side: a promotional contact policy that permits, under the fixture name. */
export function createEngagementPromotionalFixture(
  clock: () => Date = () => new Date(),
): PromotionalContactPolicyPort {
  return Object.freeze({
    evaluate: () =>
      Promise.resolve({
        policyName: FIXTURE_NAMES.frequency,
        policyVersion: 1,
        decision: 'PERMIT',
        reasonCodes: [],
        evaluatedAt: clock(),
      }),
  });
}
