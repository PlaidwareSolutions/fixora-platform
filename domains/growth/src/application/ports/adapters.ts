import type { PermissionDefinition } from '@fixora/platform-auth';
import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { isNoActiveVersion } from '@fixora/platform-policy';

import { CAMPAIGN_APPROVE, CAMPAIGN_DRAFT } from '../commands/permissions.js';
import {
  FREQUENCY_POLICY_NAME,
  type FrequencyPolicyAnswer,
  type GrowthPorts,
  type MarketingContactFacts,
  type PropertyRegionFacts,
  type ServiceRequestPropertyFacts,
  type ServiceRequestPropertyPort,
} from './ports.js';

/**
 * The composition-root adapters of Growth's ports (FIX-GROW-002 plan D-10 to D-12; ADR-0011 S2,
 * S3, S4, S6, P1; moved from `apps/api` into Growth's `./application` entry by FIX-GROW-004 D-13 so
 * `fixora-api` and `fixora-worker` build one set). Each reads its provider on the DECISION pool through the provider's facade or
 * application entry, so a recipient command that holds a request connection never waits on the
 * request pool again. Nothing is cached. Every source is taken by shape, so this module imports no
 * other domain; the bootstrap, the integration harness and the E2E server build the same adapters
 * (lesson 7). A failure is passed on as a rejection, which Growth reads as unknown and suppresses
 * (S6); only the answers named below are classified here.
 */

/** Customer & Identity's `getContactFacts` (the facade, on the decision pool). */
export interface ContactFactsSource {
  getContactFacts(
    userId: string,
    request: { readonly channel: string; readonly topic: string },
  ): Promise<{ readonly consent: string; readonly preference: string }>;
}

/** `MarketingContact`: the `marketing` topic on the audience's channel; the answer passed on as read. */
export function createMarketingContactAdapter(source: ContactFactsSource): GrowthPorts['contact'] {
  return Object.freeze({
    async readMarketingContact(userId: string, channel: string): Promise<MarketingContactFacts> {
      const view = await source.getContactFacts(userId, { channel, topic: 'marketing' });
      // any value outside Growth's vocabulary is checked again by Growth and read as unknown
      return Object.freeze({
        consent: view.consent,
        preference: view.preference,
      } as MarketingContactFacts);
    },
  });
}

/** Home Intelligence's `getProperty` (application, decision pool) and `listServiceRegions` (facade). */
export interface PropertyRegionSources {
  getProperty(propertyId: string): Promise<{
    readonly status: string;
    readonly geography: { readonly service_region_id: string | null };
  }>;
  listServiceRegions(): Promise<readonly { readonly id: string; readonly status: string }[]>;
}

/**
 * `PropertyServiceRegion` and `ServiceRegionStatus`: `undefined` for an unknown property
 * (`HOME_PROPERTY_NOT_FOUND`); a region is open only when Home Intelligence lists it `OPEN` (a
 * region with no ZIP coverage is not listed, so it is not open); every other failure rejects.
 */
export function createPropertyRegionAdapter(sources: PropertyRegionSources): GrowthPorts['region'] {
  return Object.freeze({
    async readPropertyRegion(propertyId: string): Promise<PropertyRegionFacts | undefined> {
      let property;
      try {
        property = await sources.getProperty(propertyId);
      } catch (error) {
        if (isAppError(error) && error.code === 'HOME_PROPERTY_NOT_FOUND') return undefined;
        throw error;
      }
      const regionId = property.geography.service_region_id;
      const regions = regionId === null ? [] : await sources.listServiceRegions();
      return Object.freeze({
        serviceRegionId: regionId,
        regionOpen: regions.some((r) => r.id === regionId && r.status === 'OPEN'),
        archived: property.status === 'ARCHIVED',
      });
    },
  });
}

/** Trust & Risk's `evaluatePolicy` (the facade, decision pool; an S3 allowlisted command). */
export interface PolicyEvaluator {
  evaluatePolicy(request: {
    readonly policyName: string;
    readonly subject: { readonly type: string; readonly id: string };
    readonly scope: unknown;
    readonly context: unknown;
    readonly operationId: string;
    readonly actor: { readonly type: 'user' | 'system'; readonly id: string };
  }): Promise<{
    readonly decisionId: string;
    readonly policyName: string;
    readonly policyVersion: string;
    readonly outcome: 'allow' | 'deny' | 'review';
  }>;
}

/** `v3` or `3` to 3; anything else to 0, which Growth reads as unknown. */
function versionNumber(policyVersion: string): number {
  const match = /^v?([1-9][0-9]{0,8})$/.exec(policyVersion);
  return match?.[1] === undefined ? 0 : Number(match[1]);
}

/**
 * `FrequencyPolicy` (OD-W9-05). No definition is declared (the policy's shape is the founder's to
 * name), so Trust & Risk answers `POLICY_NOT_DECLARED`; once declared, no active version is
 * `POLICY_UNRESOLVED` with the basis `NO_ACTIVE_VERSION`. Both are `UNDECIDED`: the placeholder
 * "every recipient is suppressed, frequency policy undecided". `allow` permits and `deny` denies; a
 * `review` is not a frequency answer Growth can act on (no person reviews a send), so it rejects and
 * the recipient is suppressed as unknown. The scope is the platform's and the context is empty until
 * the definition names one.
 */
export function createFrequencyPolicyAdapter(evaluator: PolicyEvaluator): GrowthPorts['frequency'] {
  return Object.freeze({
    async evaluateFrequency(
      request: Parameters<GrowthPorts['frequency']['evaluateFrequency']>[0],
    ): Promise<FrequencyPolicyAnswer> {
      let decision;
      try {
        decision = await evaluator.evaluatePolicy({
          policyName: FREQUENCY_POLICY_NAME,
          subject: request.subject,
          scope: { geography: {} },
          context: {},
          operationId: request.operationId,
          actor: request.actor,
        });
      } catch (error) {
        if (isAppError(error) && error.code === 'POLICY_NOT_DECLARED') return UNDECIDED;
        if (isAppError(error) && error.code === 'POLICY_UNRESOLVED' && isNoActiveVersion(error)) {
          return UNDECIDED;
        }
        throw error;
      }
      if (decision.outcome === 'review') {
        throw new Error('the frequency policy answered review: unknown to Growth');
      }
      return Object.freeze({
        kind: 'DECIDED',
        decision: decision.outcome === 'allow' ? 'PERMIT' : 'DENY',
        policyName: decision.policyName,
        policyVersion: versionNumber(decision.policyVersion),
        decisionId: decision.decisionId,
      });
    },
  });
}

const UNDECIDED: FrequencyPolicyAnswer = Object.freeze({ kind: 'UNDECIDED' });

/** Customer & Identity's staff-grant check (`application.staffGrants`, FIX-PLAT-010 D-16). */
export interface CampaignStaffGrantChecks {
  readonly lockActiveStaffGrant: (
    tx: Transaction,
    userId: string,
    permission: PermissionDefinition,
  ) => Promise<boolean>;
}

/**
 * `CampaignStaffGrants` (D-8): the approver's `campaign.approve` and the proposer's
 * `campaign.draft`, share-locked and re-read in the approval's own transaction. Growth reads no
 * identity table; Customer & Identity answers through its composition-root entry.
 */
export function createCampaignStaffGrantsAdapter(
  staffGrants: CampaignStaffGrantChecks,
): GrowthPorts['staffGrants'] {
  return Object.freeze({
    lockApproverGrant: (tx: Transaction, userId: string) =>
      staffGrants.lockActiveStaffGrant(tx, userId, CAMPAIGN_APPROVE.permission),
    proposerStillEligible: (tx: Transaction, userId: string) =>
      staffGrants.lockActiveStaffGrant(tx, userId, CAMPAIGN_DRAFT.permission),
  });
}

/** Marketplace Fulfillment's `requestFacts` lookup (application, decision pool). */
export interface ServiceRequestSource {
  requestFacts(serviceRequestId: string): Promise<ServiceRequestPropertyFacts | undefined>;
}

/** `ServiceRequestProperty` (FIX-VS-011 plan F-3, F-8): the home and the requester; nothing else is passed on. */
export function createServiceRequestPropertyAdapter(
  source: ServiceRequestSource,
): ServiceRequestPropertyPort {
  return Object.freeze({
    async readRequestFacts(
      serviceRequestId: string,
    ): Promise<ServiceRequestPropertyFacts | undefined> {
      const found = await source.requestFacts(serviceRequestId);
      return found === undefined
        ? undefined
        : Object.freeze({
            propertyId: found.propertyId,
            requesterUserId: found.requesterUserId,
          });
    },
  });
}

export interface GrowthPortSources {
  readonly contactFacts: ContactFactsSource;
  readonly propertyRegion: PropertyRegionSources;
  readonly policy: PolicyEvaluator;
  readonly staffGrants: CampaignStaffGrantChecks;
}

/** The four ports, over their sources. */
export function composeGrowthPorts(sources: GrowthPortSources): GrowthPorts {
  return Object.freeze({
    contact: createMarketingContactAdapter(sources.contactFacts),
    region: createPropertyRegionAdapter(sources.propertyRegion),
    frequency: createFrequencyPolicyAdapter(sources.policy),
    staffGrants: createCampaignStaffGrantsAdapter(sources.staffGrants),
  });
}
