import { randomUUID } from 'node:crypto';

import type {
  Campaign,
  CampaignRecipient,
  CampaignRun,
  CampaignVersion,
  CampaignVersionContents,
  Segment,
} from '../aggregates/model.js';
import type { CampaignState, RecipientState } from '../value-objects/vocabulary.js';
import type { CampaignApproval } from './invariant-rules.js';
import type { EvaluationFacts, SendFacts } from './recipient-facts.js';

/** Loaded-aggregate stand-ins and facts for the pure rules (test-only). */

export const at = new Date('2026-12-01T12:00:00.000Z');
export const minutes = (n: number): number => n * 60_000;
export const before = (n: number): Date => new Date(at.getTime() - minutes(n));
export const after = (n: number): Date => new Date(at.getTime() + minutes(n));

export const CAMPAIGN = randomUUID();
export const VERSION = randomUUID();
export const AUDIENCE = randomUUID();
export const RUN = randomUUID();
export const DRAFTER = randomUUID();
export const SECOND_DRAFTER = randomUUID();
export const APPROVER = randomUUID();
const RECIPIENT = randomUUID();
const USER = randomUUID();

export function campaign(
  state: CampaignState,
  overrides: Partial<Omit<Campaign, 'state'>> = {},
): Campaign {
  return Object.freeze({
    id: CAMPAIGN,
    campaignType: 'SEASONAL_MAINTENANCE_REMINDER',
    displayName: 'Autumn furnace check',
    state,
    stateChangedAt: at,
    version: 3,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  });
}

/** The campaign's run; `open` started and not ended, `fresh` not started. */
export function run(
  kind: 'fresh' | 'open' | 'ended' = 'open',
  overrides: Partial<CampaignRun> = {},
): CampaignRun {
  return Object.freeze({
    id: RUN,
    campaignId: CAMPAIGN,
    campaignVersionId: VERSION,
    scheduledFor: at,
    startedAt: kind === 'fresh' ? null : before(60),
    endedAt: kind === 'ended' ? before(1) : null,
    version: 2,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  });
}

export function recipient(
  state: RecipientState,
  overrides: Partial<Omit<CampaignRecipient, 'state'>> = {},
): CampaignRecipient {
  return Object.freeze({
    id: RECIPIENT,
    campaignRunId: RUN,
    recipientUserId: USER,
    propertyId: null,
    state,
    stateChangedAt: before(30),
    reasonCode: null,
    consentCheckedAt: null,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  });
}

export function contents(
  overrides: Partial<{
    audienceDefinitionId: string | null;
    trigger: CampaignVersionContents['trigger'];
  }> = {},
): CampaignVersionContents {
  return Object.freeze({
    version: Object.freeze({
      id: VERSION,
      campaignId: CAMPAIGN,
      versionNumber: 1,
      audienceDefinitionId:
        overrides.audienceDefinitionId === undefined ? AUDIENCE : overrides.audienceDefinitionId,
      createdAt: at,
      updatedAt: at,
    }),
    trigger:
      overrides.trigger === undefined
        ? Object.freeze({
            id: randomUUID(),
            campaignVersionId: VERSION,
            triggerType: 'STAFF_SCHEDULED' as const,
            createdAt: at,
          })
        : overrides.trigger,
    eligibilityRules: Object.freeze([]),
    suppressionRules: Object.freeze([]),
  });
}

/** The loaded campaign version of the fixtures (the one validated and approved). */
export const campaignVersion = (overrides: Partial<CampaignVersion> = {}): CampaignVersion =>
  Object.freeze({ ...contents().version, ...overrides });

export function segment(attribute: string, value: string | null = randomUUID()): Segment {
  return Object.freeze({
    id: randomUUID(),
    audienceDefinitionId: AUDIENCE,
    attribute: attribute as Segment['attribute'],
    attributeValue: value,
    createdAt: at,
  });
}

export const SEGMENTS = Object.freeze([
  segment('OPEN_SERVICE_REGION'),
  segment('MARKETING_CONSENT', null),
]);

export function approval(overrides: Partial<CampaignApproval> = {}): CampaignApproval {
  return Object.freeze({
    campaignVersionId: VERSION,
    draftedByUserIds: Object.freeze([DRAFTER, SECOND_DRAFTER]),
    approvedByUserId: APPROVER,
    ...overrides,
  });
}

// facts ---------------------------------------------------------------------------------------

export const contactRead = (overrides: Record<string, unknown> = {}) =>
  Object.freeze({
    origin: 'OWNING_DOMAIN_READ',
    readAt: before(1),
    marketingConsent: 'GRANTED',
    preference: 'ALLOWED',
    suppressed: false,
    ...overrides,
  });

export const audienceRead = (overrides: Record<string, unknown> = {}) =>
  Object.freeze({
    origin: 'OWNING_DOMAIN_READ',
    readAt: before(1),
    matchesAudience: true,
    ...overrides,
  });

/** A frequency decision as FIX-GROW-002 would pass it once OD-W9-05 is decided (a test value). */
export const PERMIT = Object.freeze({
  policyName: 'growth.promotional-frequency',
  policyVersion: 1,
  decision: 'PERMIT',
});
export const DENY = Object.freeze({ ...PERMIT, decision: 'DENY' });

/** A freshness bound as a governed input would carry it (a test value, not a decision). */
export const FRESHNESS = Object.freeze({
  policyName: 'growth.consent-read-freshness',
  policyVersion: 1,
  maxReadAgeMs: minutes(5),
});

/** An attribution rule as OD-W9-10 option B would carry it (a test value, not a decision). */
export const ATTRIBUTION = Object.freeze({
  policyName: 'growth.attribution',
  policyVersion: 1,
  windowMs: minutes(60 * 24),
});

export function evaluationFacts(overrides: Partial<Record<keyof EvaluationFacts, unknown>> = {}) {
  return Object.freeze({
    audience: audienceRead(),
    contact: contactRead(),
    frequency: PERMIT,
    ...overrides,
  }) as EvaluationFacts;
}

export function sendFacts(overrides: Partial<Record<keyof SendFacts, unknown>> = {}) {
  return Object.freeze({
    contact: contactRead(),
    frequency: PERMIT,
    consentFreshness: FRESHNESS,
    ...overrides,
  }) as SendFacts;
}

export const observedEvent = (occurredAt: Date = before(10)) =>
  Object.freeze({ eventId: randomUUID(), eventType: 'SERVICE_REQUEST_CREATED', occurredAt });

export const OUTCOMES = Object.freeze({
  accepted: Object.freeze({ kind: 'ACCEPTED' }),
  refused: Object.freeze({ kind: 'REFUSED' }),
  failed: Object.freeze({ kind: 'FAILED' }),
});
