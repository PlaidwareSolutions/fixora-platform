import { createCustomerIdentityFacade } from '@fixora/domain-customer-identity';
import {
  type EngagementWorker,
  type NoticeRecipientsPort,
  createContactFactsAdapter,
  createEngagementWorker,
  validateDeliverySettings,
} from '@fixora/domain-engagement/application';
import type { Database } from '@fixora/platform-database';
import type { Logger, Telemetry } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';

/**
 * The Engagement side of `fixora-worker` (FIX-ENG-004 plan D-7, D-10, D-16). Every read of another
 * domain runs on the DECISION pool (ADR-0011 P1), so a consumer or job that holds a transaction of the
 * worker's pool never waits on it again: Customer & Identity's `getContactFacts` (its public facade),
 * Diagnosis's case owner, Fulfillment's request facts and Service Execution's work-order facts (their
 * application readers and lookups, composed by the bootstrap over the decision pool and passed in:
 * one module reaches one domain's application entry, ARCH_ROUTE_SINGLE_APPLICATION). Each read is
 * one transaction at depth 1 (P2); a rejection propagates, so the delivery retries (S6).
 *
 * The settings are engineering constants of this deployable, like `FULFILLMENT_RETRY_SETTINGS`: no
 * worker variable, and **none is a founder, legal or commercial value** (FIX-ENG-002 D-16). The
 * retry budget and backoff are the same engineering values as Fulfillment's (three attempts; one
 * minute doubling to fifteen); an attempt still open after fifteen minutes is stale (the in-app
 * channel answers within the same job run, so fifteen minutes means it never will).
 */
const MINUTE_MS = 60_000;

export const ENGAGEMENT_DELIVERY_SETTINGS = validateDeliverySettings(
  { intervalMs: MINUTE_MS, runBoundMs: 45_000, pageSize: 100 },
  {
    retryPolicy: { policyName: 'engagement.delivery-retry', policyVersion: 1, maxAttempts: 3 },
    backoffBaseMs: MINUTE_MS,
    backoffMaxMs: 15 * MINUTE_MS,
    staleSentAfterMs: 15 * MINUTE_MS,
  },
);

export interface EngagementLookups {
  /** Diagnosis `createDiagnosisCaseOwnerReader(...).caseOwner` on the decision pool. */
  readonly caseOwner: (id: string) => Promise<string | undefined>;
  /** Fulfillment `lookups.requestFacts` on the decision pool. */
  readonly requestFacts: (id: string) => Promise<{ readonly requesterUserId: string } | undefined>;
  /** Service Execution `lookups.workOrderFacts` on the decision pool. */
  readonly workOrderFacts: (
    id: string,
  ) => Promise<{ readonly serviceRequestId: string } | undefined>;
}

/** The three recipient ports over the providers' reads (D-7); `null` for an unknown record. */
export function createNoticeRecipients(lookups: EngagementLookups): NoticeRecipientsPort {
  return Object.freeze({
    diagnosticCaseOwner: async (id: string) => (await lookups.caseOwner(id)) ?? null,
    serviceRequestRequester: async (id: string) =>
      (await lookups.requestFacts(id))?.requesterUserId ?? null,
    workOrderServiceRequest: async (id: string) =>
      (await lookups.workOrderFacts(id))?.serviceRequestId ?? null,
  });
}

export function composeEngagementWorker(options: {
  readonly database: Database;
  readonly decisionDatabase: Database;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
  readonly outbox: Outbox;
  readonly lookups: EngagementLookups;
}): EngagementWorker {
  return createEngagementWorker({
    database: options.database,
    logger: options.logger,
    telemetry: options.telemetry,
    outbox: options.outbox,
    contactFacts: createContactFactsAdapter(
      createCustomerIdentityFacade({ database: options.decisionDatabase }),
    ),
    recipients: createNoticeRecipients(options.lookups),
    jobs: ENGAGEMENT_DELIVERY_SETTINGS.jobs,
    retry: ENGAGEMENT_DELIVERY_SETTINGS.retry,
  });
}
