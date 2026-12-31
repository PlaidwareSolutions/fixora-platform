import {
  type CustomerIdentityFacade,
  createCustomerIdentityFacade,
} from '@fixora/domain-customer-identity';
import {
  type EmailChannel,
  type EngagementWorker,
  type MarketingOptOutRecorder,
  type NoticeRecipientsPort,
  type PromotionalContactPolicyPort,
  type PromotionalDeliveryMode,
  type UnsubscribeLinks,
  createContactFactsAdapter,
  createDeliveryAddressAdapter,
  createEngagementWorker,
  createMarketingOptOutAdapter,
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
 * The settings are engineering constants of this deployable (no worker variable), and **none is a
 * founder, legal or commercial value** (FIX-ENG-002 D-16; review m-5). They are the retry settings
 * of the IN-APP channel, which records its own answer right after the send and does not fail in
 * practice: three attempts, one minute doubling to fifteen; an attempt still open after fifteen
 * minutes is stale (the in-app answer lands within the same job run, so it never will). They are
 * not a contact cadence: how often a person may be re-contacted on EMAIL is a product question the
 * founder owns (recorded for FIX-ENG-006), never these constants. Version 1 of these settings.
 */
const MINUTE_MS = 60_000;

export const ENGAGEMENT_DELIVERY_SETTINGS = validateDeliverySettings(
  { intervalMs: MINUTE_MS, runBoundMs: 45_000, pageSize: 100 },
  {
    maxAttempts: 3,
    settingsVersion: 1,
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
  /** Fulfillment `lookups.homeownerQuestion` on the decision pool (G-ID-009-4). */
  readonly homeownerQuestion: (id: string) => Promise<
    | {
        readonly waitsFor: {
          readonly requesterUserId: string;
          readonly propertyId: string;
        } | null;
      }
    | undefined
  >;
  /** Service Execution `lookups.workOrderFacts` on the decision pool. */
  readonly workOrderFacts: (
    id: string,
  ) => Promise<{ readonly serviceRequestId: string } | undefined>;
}

/** The recipient ports over the providers' reads (D-7); `null` for an unknown record. */
export function createNoticeRecipients(
  lookups: EngagementLookups,
  /** Customer & Identity on the decision pool: the homes a person has now, and who administers a company now. */
  identity: Pick<CustomerIdentityFacade, 'getPropertyAccess' | 'listOrganizationAdministrators'>,
): NoticeRecipientsPort {
  return Object.freeze({
    diagnosticCaseOwner: async (id: string) => (await lookups.caseOwner(id)) ?? null,
    serviceRequestRequester: async (id: string) =>
      (await lookups.requestFacts(id))?.requesterUserId ?? null,
    // as on the person's own page: the question is open, and they still have the home of the request
    homeownerQuestionAnswerer: async (id: string) => {
      const question = await lookups.homeownerQuestion(id);
      if (question === undefined) return null;
      if (question.waitsFor === null) return { userId: null };
      const { requesterUserId, propertyId } = question.waitsFor;
      const { propertyIds } = await identity.getPropertyAccess(requesterUserId);
      return { userId: propertyIds.includes(propertyId) ? requesterUserId : null };
    },
    companyAdministrators: (id: string) => identity.listOrganizationAdministrators(id),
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
  /** FIX-ENG-006 D-4: absent (the default everywhere), the email channel is off. */
  readonly emailChannel?: EmailChannel;
  /** FIX-ENG-007 D-12: absent, `OFF` (every promotional notice is refused at the recheck). */
  readonly promotionalDelivery?: PromotionalDeliveryMode;
  /** FIX-PLAT-011: the fixture policy answer; absent, Engagement's own port (`null`: undecided). */
  readonly promotionalPolicy?: PromotionalContactPolicyPort;
  /** FIX-ENG-007 D-10: absent, no unsubscribe link is issued, so no promotional email is sent. */
  readonly unsubscribeLinks?: UnsubscribeLinks;
  /**
   * FIX-ENG-007 D-11: Customer & Identity's `RecordMarketingOptOut` in its own transaction (the
   * bootstrap passes the Customer & Identity worker; this module reaches one application entry).
   */
  readonly marketingOptOutRecorder?: MarketingOptOutRecorder;
}): EngagementWorker {
  const identity = createCustomerIdentityFacade({ database: options.decisionDatabase });
  return createEngagementWorker({
    database: options.database,
    logger: options.logger,
    telemetry: options.telemetry,
    outbox: options.outbox,
    contactFacts: createContactFactsAdapter(identity),
    // FIX-ENG-006 D-10: the verified address at the hand-off, on the decision pool, never kept
    deliveryAddress: createDeliveryAddressAdapter(identity),
    ...(options.emailChannel === undefined ? {} : { emailChannel: options.emailChannel }),
    recipients: createNoticeRecipients(options.lookups, identity),
    ...(options.promotionalDelivery === undefined
      ? {}
      : { promotionalDelivery: options.promotionalDelivery }),
    ...(options.promotionalPolicy === undefined
      ? {}
      : { promotionalPolicy: options.promotionalPolicy }),
    ...(options.unsubscribeLinks === undefined
      ? {}
      : { unsubscribeLinks: options.unsubscribeLinks }),
    ...(options.marketingOptOutRecorder === undefined
      ? {}
      : { marketingOptOut: createMarketingOptOutAdapter(options.marketingOptOutRecorder) }),
    jobs: ENGAGEMENT_DELIVERY_SETTINGS.jobs,
    retry: ENGAGEMENT_DELIVERY_SETTINGS.retry,
  });
}
