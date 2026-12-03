import { randomUUID } from 'node:crypto';

import type {
  AudienceCandidatesPort,
  FrequencyPolicyPort,
  PropertyRegionPort,
} from '@fixora/domain-growth/application';

import { FIXTURE_NAMES, type FixtureCandidate } from './fixture-config.js';

/**
 * The Growth side of the fixture composition (FIX-PLAT-011; see `fixture-config.ts`). A module of its
 * own: one module reaches one domain's application entry (ARCH_ROUTE_SINGLE_APPLICATION).
 */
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
  audience: ReadonlyMap<string, readonly FixtureCandidate[]>,
): GrowthFixtures {
  const regionOfProperty = new Map<string, string>();
  for (const [regionId, people] of audience) {
    for (const person of people) {
      regionOfProperty.set(person.propertyId, regionId);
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
