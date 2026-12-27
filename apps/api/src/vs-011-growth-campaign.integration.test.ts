import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';

import {
  type EmailSwitchOn,
  type EngagementWorker,
  type PromotionalContactPolicyPort,
  composeEngagementApplication,
  createContactFactsAdapter,
  createEngagementWorker,
  createMarketingOptOutAdapter,
  issueUnsubscribeToken,
  readUnsubscribeKeyring,
  validateDeliverySettings,
} from '@fixora/domain-engagement/application';
import { createCustomerIdentityFacade } from '@fixora/domain-customer-identity';
import {
  type AudienceCandidate,
  type AudienceCandidatesPort,
  type FrequencyPolicyPort,
  type FrequencyPolicyRequest,
  type GrowthPorts,
  type GrowthWorker,
  createGrowthWorker,
  createMarketingContactAdapter,
  createPropertyRegionAdapter,
  createServiceRequestPropertyAdapter,
  validateGrowthJobSettings,
} from '@fixora/domain-growth/application';
import { createHomeIntelligenceFacade } from '@fixora/domain-home-intelligence';
import { composeFulfillmentApplication } from '@fixora/domain-marketplace-fulfillment/application';
import { createOperationsCaseIntake } from '@fixora/domain-operations/application';
import {
  createDeclaredPolicies,
  technicianComplianceContextSchema,
  technicianCompliancePolicy,
} from '@fixora/domain-trust-risk';
import { SecretValue } from '@fixora/platform-config';
import type { Transaction } from '@fixora/platform-database';
import {
  assertValidEvent,
  findRepositoryRoot,
  loadEventContracts,
  systemActorId,
} from '@fixora/platform-events';
import { type EventConsumer, consumeOnce } from '@fixora/platform-idempotency';
import {
  continueCorrelation,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { createQueueConnection } from '@fixora/platform-queues';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { composeUnsubscribeLinks } from './composition/engagement-unsubscribe.js';
import { FULFILLMENT_POLICY_DEFINITIONS } from './fulfillment-policy-definitions.js';
import {
  type DiagnosisActors,
  publishedCase,
  setUpDiagnosisActors,
} from './test-support/diagnosis-actors.js';
import { ADDRESS, createPropertyCall, grantHousehold, homeowner } from './test-support/home-api.js';
import {
  type CallResult,
  type IdentityApi,
  type Principal,
  activeUser,
  requestLines,
  sessionAs,
  startIdentityApi,
  testDatabaseUrl,
} from './test-support/identity-api.js';
import { type WorkerProcess, createWorkerProcess } from './test-support/worker-process.js';

/**
 * FIX-VS-011 Part 1, step 1a (plan `docs/implementation/FIX-VS-011-plan.md`, revision 2): the
 * server-side proof of a lifecycle growth campaign. Who Fixora may contact is rechecked before the
 * send request (Growth) and again at delivery (Engagement), a person unsubscribes without a session,
 * a second person approves, a forced job failure pauses the run and changes no service record, and
 * a later service request and a later completed job of the same home are recorded as facts, with no
 * conversion claimed (OD-W9-10 A; plan section 10).
 *
 * Over the real HTTP pipeline (`startIdentityApi`: the real `Authorizer` with the migrated seeds, the
 * real Growth staff routes and staff-grant port, the consent and preference routes, the Engagement
 * inbox, template, suppression and unsubscribe routes, the Fulfillment request route, the Operations
 * case routes and the platform record routes) and real PostgreSQL and Redis. The Growth and
 * Engagement worker sides run in this process (plan D-2) over the real outbox: rows are read from
 * `platform.outbox_events`, validated against their registered contract and handed to the chosen
 * consumer through `consumeOnce`; jobs run by hand. The real `fixora-worker` runs once, last (D-9 b).
 *
 * Every policy, bound and candidate list here is a TEST FIXTURE named `vs011.fixture-*` (plan D-3),
 * never a proposal for a real value. Every identity is synthetic; no real person is reached; OD-W9-03
 * and OD-W9-22 are open. Needs `pnpm build` (the worker runs from `apps/worker/dist/main.js`),
 * `DATABASE_URL` for a dedicated test database and `REDIS_URL`.
 */

// ---- fixtures and vocabulary ---------------------------------------------------------------------
const FIXTURE = Object.freeze({
  frequency: 'vs011.fixture-frequency',
  freshness: 'vs011.fixture-consent-freshness',
  candidates: 'vs011.fixture-audience-candidates',
  keyring: 'vs011.fixture-unsubscribe-keyring',
  standIn: 'vs011.fixture-in-app-channel-stand-in',
  switchOn: 'vs011.fixture-email-switch-on',
  delivery: 'vs011.fixture-promotional-delivery-test-mode',
});
const CAMPAIGN_TYPE = 'SEASONAL_MAINTENANCE_REMINDER';
const TEMPLATE_KEY = 'PROMOTIONAL_SEASONAL_MAINTENANCE_REMINDER';
const WORDING = 'VS011 fixture wording: a seasonal maintenance reminder from Fixora.';
const REASON = 'VS011 fixture campaign for the FIX-VS-011 proof';
const creator = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const approver = { type: 'user' as const, id: '1c9a3d4f-6e2b-4a7c-8d8e-3f5b7c9d1e2f' };
const DAY = 86_400_000;
const minutes = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();
const SCHEDULED_FOR = new Date(Date.now() + 7 * DAY).toISOString();
/** The fixture ZIP of each extra region (R1 is the seeded region over the fixture address's ZIP). */
const REGION_ZIPS = { R2: '77401', R3: '77402', R4: '77403', R5: '77404', R6: '77405' } as const;
type RegionKey = 'R1' | keyof typeof REGION_ZIPS;

const EV = Object.freeze({
  CREATED: 'fixora.growth.campaign_created',
  SCHEDULED: 'fixora.growth.campaign_scheduled',
  RUN_STARTED: 'fixora.growth.campaign_run_started',
  ELIGIBLE: 'fixora.growth.campaign_recipient_eligible',
  SUPPRESSED: 'fixora.growth.campaign_recipient_suppressed',
  SEND_REQUESTED: 'fixora.growth.campaign_send_requested',
  CONVERTED: 'fixora.growth.campaign_converted',
  CONSENT_WITHDRAWN: 'fixora.customer_identity.consent_withdrawn',
  PREFERENCE_CHANGED: 'fixora.customer_identity.communication_preference_changed',
  NOTIFICATION_CREATED: 'fixora.engagement.notification_created',
  DELIVERED: 'fixora.engagement.notification_delivered',
  FAILED: 'fixora.engagement.notification_failed',
  SUPPRESSION_CREATED: 'fixora.engagement.suppression_created',
});
const CONSUMER = Object.freeze({
  consentWithdrawn: 'growth.consent-withdrawn',
  preferenceChanged: 'growth.preference-changed',
  delivered: 'growth.notification-delivered',
  failed: 'growth.notification-failed',
  serviceRequested: 'growth.service-requested',
  workCompleted: 'growth.work-completed',
  campaignSend: 'engagement.campaign-send-requested',
  engagementPreference: 'engagement.preference-changed',
  intake: 'operations.notification-failed',
});
const JOB = Object.freeze({
  evaluate: 'growth.evaluate-campaign-audience',
  process: 'growth.process-campaign-recipients',
  send: 'engagement.send-notification',
  retry: 'engagement.retry-delivery',
  optOut: 'engagement.marketing-opt-out-forward',
});
const SENDER = { type: 'system' as const, id: systemActorId(JOB.send) };
/** The real worker's scheduled job names (its log line `scheduled job finished`). */
const WORKER_JOB = Object.freeze({
  evaluate: 'growth-evaluate-campaign-audience',
  process: 'growth-process-campaign-recipients',
  send: 'engagement-send-notification',
});
const WORKER_IDENTITY = {
  service_name: 'fixora-worker',
  service_version: 'test',
  environment: 'development' as const,
};
/** The schemas a campaign must never change (plan D-9: "changes no service record"). */
const SERVICE_SCHEMAS = ['home', 'fulfillment', 'service', 'supply', 'commerce', 'identity'];
/**
 * The campaign-only windows (tests 5, 9 and 12) also hold the Diagnosis and Intelligence rows
 * still (OD-W9-20: no AI writes content or picks recipients; review item 5).
 */
const WINDOW_SCHEMAS = [...SERVICE_SCHEMAS, 'diagnosis', 'intelligence'];

// test-only signing keys, derived in this file (the engagement-unsubscribe suite's pattern)
const testKey = (label: string) =>
  createHash('sha256').update(`vs011 unsubscribe suite ${label}`).digest('base64');
const KEYS = `k1:${testKey('k1')}`;
const keyring = readUnsubscribeKeyring(KEYS);
const unsubscribeLinks = composeUnsubscribeLinks({
  ENGAGEMENT_UNSUBSCRIBE_SIGNING_KEYS: new SecretValue(KEYS),
  ENGAGEMENT_UNSUBSCRIBE_LINK_LIFETIME: undefined,
  ENGAGEMENT_UNSUBSCRIBE_BASE_URL: undefined,
  ENGAGEMENT_UNSUBSCRIBE_POST_URL: undefined,
});

/**
 * FIX-VS-005 8a: the events each successful route hop leaves under its correlation id, by its actor
 * (events written by a system consumer that continued the correlation are not the hop's).
 */
const EVENTS_OF_OPERATION: Readonly<Record<string, readonly string[]>> = {
  createCampaign: [EV.CREATED],
  scheduleCampaign: [EV.SCHEDULED],
  startCampaignRun: [EV.RUN_STARTED],
  grantConsent: ['fixora.customer_identity.consent_granted'],
  updateCommunicationPreference: [EV.PREFERENCE_CHANGED],
  createSuppression: [EV.SUPPRESSION_CREATED],
  createProperty: ['fixora.home_intelligence.property_created'],
  createServiceRequest: ['fixora.marketplace_fulfillment.service_requested'],
  assignOpsCase: ['fixora.operations.ops_case_assigned'],
  resolveOpsCase: ['fixora.operations.ops_case_resolved'],
};

function redisUrl(): string {
  const raw = process.env.REDIS_URL;
  if (raw === undefined || raw === '')
    throw new Error('REDIS_URL must be set; this suite fails closed without it');
  return raw;
}

/** One recorded step of the proof (plan D-14). */
interface Evidence {
  readonly n: number;
  readonly scenario: string;
  readonly step: string;
  readonly actor: string;
  readonly operation: string;
  readonly status: number | null;
  readonly code: string | null;
  readonly outcome: string;
  readonly at: string;
  readonly correlation_id: string | null;
  readonly actor_user_id: string | null;
  /** A route step: its HTTP method. */
  readonly method?: string;
  /** A consumer step: the correlation ids of the events it handed over (review item 18). */
  readonly correlation_ids?: readonly string[];
}

interface Who {
  readonly name: string;
  readonly principal: Principal | undefined;
  readonly userId?: string;
}
interface Person extends Who {
  readonly principal: Principal;
  readonly userId: string;
}
interface Homeowner extends Person {
  readonly householdId: string;
  readonly properties: Map<RegionKey, string>;
}
interface CampaignView {
  id: string;
  version: number;
  state: string;
  versions: { id: string }[];
  runs: { id: string }[];
}
interface RecipientRow extends Record<string, unknown> {
  id: string;
  recipient_user_id: string;
  state: string;
  reason_code: string | null;
}
interface NoticeRow extends Record<string, unknown> {
  id: string;
  recipient_user_id: string;
  state: string;
  channel: string;
  final_reason: string | null;
  related_record_id: string | null;
  source_event_id: string | null;
}
type Envelope = Parameters<EventConsumer['handle']>[1];
type JobRunContext = Parameters<GrowthWorker['evaluateCampaignAudienceJob']['run']>[0];
type FrequencyAnswer = 'PERMIT' | 'DENY' | 'UNDECIDED';
type PolicyAnswer = 'PERMIT' | 'DENY' | null;

describe('FIX-VS-011 part 1 step 1a: a lifecycle growth campaign, consent rechecked twice (server side)', () => {
  let api: IdentityApi | undefined;
  let worker: WorkerProcess | undefined;
  /** The same worker with delivery `test` and nothing else: no fixture composition (test 12b). */
  let testModeWorker: WorkerProcess | undefined;
  const a = (): IdentityApi => {
    if (api === undefined) throw new Error('api not started');
    return api;
  };
  const w = (): WorkerProcess => {
    if (worker === undefined) throw new Error('worker not created');
    return worker;
  };
  const evidence: Evidence[] = [];
  let scenario = 'setup';
  const root = findRepositoryRoot(process.cwd()) ?? '';
  const contracts = loadEventContracts({ repositoryRoot: root });
  const outbox = createOutbox({ contracts });
  const workerSink = createMemorySink();
  const logger = createLogger({ identity: WORKER_IDENTITY, sink: workerSink, level: 'debug' });
  const suiteStartedAt = new Date(Date.now() - 60_000);

  // the cast (plan D-6)
  let sA: Person; // drafts and validates
  let sB: Person; // approves and starts
  let sC: Person; // authors C1's version
  let sD: Person; // ops_agent
  let diagnosis: DiagnosisActors;
  const H = new Map<string, Homeowner>();
  const h = (key: string): Homeowner => {
    const found = H.get(key);
    if (found === undefined) throw new Error(`no homeowner ${key}`);
    return found;
  };
  const region = new Map<RegionKey, string>();
  const regionOf = (key: RegionKey): string => {
    const id = region.get(key);
    if (id === undefined) throw new Error(`no region ${key}`);
    return id;
  };
  const campaigns = new Map<string, CampaignView>();
  const campaign = (key: string): CampaignView => {
    const found = campaigns.get(key);
    if (found === undefined) throw new Error(`no campaign ${key}`);
    return found;
  };
  const runOf = (key: string): string => campaign(key).runs[0]?.id ?? '';

  // ---- the fixtures of plan D-3 --------------------------------------------------------------
  /** (a) `vs011.fixture-audience-candidates`: per region, its synthetic homeowners and properties. */
  const candidateLists = new Map<string, AudienceCandidate[]>();
  const malformed = new Set<string>();
  const candidates: AudienceCandidatesPort = Object.freeze({
    listCandidates(request: {
      readonly serviceRegionId: string;
      readonly after: string | null;
      readonly limit: number;
    }) {
      if (malformed.has(request.serviceRegionId)) {
        // a malformed page: the source's contract fault (D-9 a)
        return Promise.resolve({ candidates: 'not-a-list', next: 7 } as never);
      }
      const all = candidateLists.get(request.serviceRegionId) ?? [];
      const from = request.after === null ? 0 : Number(request.after);
      const page = all.slice(from, from + request.limit);
      const next = from + request.limit < all.length ? String(from + request.limit) : null;
      return Promise.resolve({ candidates: page, next });
    },
  });
  /** (c) the Growth frequency port: recipient to user by a test-only read, then the person's answer. */
  const growthFrequency = new Map<string, FrequencyAnswer>();
  const frequency: FrequencyPolicyPort = Object.freeze({
    async evaluateFrequency(request: FrequencyPolicyRequest) {
      const [row] = await a().admin.rows<{ recipient_user_id: string }>(
        'SELECT recipient_user_id::text FROM growth.campaign_recipients WHERE id = $1',
        [request.subject.id],
      );
      const answer = growthFrequency.get(row?.recipient_user_id ?? '') ?? 'UNDECIDED';
      if (answer === 'UNDECIDED') return { kind: 'UNDECIDED' as const };
      return {
        kind: 'DECIDED' as const,
        decision: answer,
        policyName: FIXTURE.frequency,
        policyVersion: 1,
        decisionId: randomUUID(),
      };
    },
  });
  /** (d) the Engagement promotional policy port: per person `PERMIT`, `DENY` or `null`. */
  const engagementPolicy = new Map<string, PolicyAnswer>();
  const promotionalPolicy: PromotionalContactPolicyPort = Object.freeze({
    evaluate(request: { readonly userId: string }) {
      const answer = engagementPolicy.get(request.userId) ?? null;
      return Promise.resolve(
        answer === null
          ? null
          : {
              policyName: FIXTURE.frequency,
              policyVersion: 1,
              decision: answer,
              reasonCodes: [],
              evaluatedAt: new Date(),
            },
      );
    },
  });
  /** (b) `vs011.fixture-consent-freshness` v1: a test bound long enough for one job run. */
  const consentFreshness = Object.freeze({
    policyName: FIXTURE.freshness,
    policyVersion: 1,
    maxReadAgeMs: 60_000,
  });
  /** The email switch-on of the C6 fact only (see section 9): an instant before the suite. */
  const emailSwitchOn: EmailSwitchOn = Object.freeze({
    switchedOnAt: suiteStartedAt.toISOString(),
    decisionRecord: `${FIXTURE.switchOn} (a test fixture, not a decision)`,
  });

  let growth: GrowthWorker; // the bound, the default page
  let growthHeld: GrowthWorker; // no bound (as every composition on main)
  let growthPaged: GrowthWorker; // the bound, page size 1 (D-9 a)
  let engagement: EngagementWorker;
  let engagementApp: ReturnType<typeof composeEngagementApplication>;
  let consumers: EventConsumer[] = [];

  // ---- helpers ---------------------------------------------------------------------------------
  const sql = <R extends Record<string, unknown>>(text: string, params: readonly unknown[] = []) =>
    a().admin.rows<R>(text, params as never[]);
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
      a().database.transaction(work),
    );
  const until = async (
    description: string,
    check: () => Promise<boolean>,
    ms = 30_000,
  ): Promise<void> => {
    const deadline = Date.now() + ms;
    while (!(await check())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${description}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  function note(
    step: string,
    actor: string,
    operation: string,
    outcome: string,
    correlationId: string | null = null,
    correlationIds?: readonly string[],
  ): void {
    evidence.push({
      ...(correlationIds === undefined ? {} : { correlation_ids: correlationIds }),
      n: evidence.length + 1,
      scenario,
      step,
      actor,
      operation,
      status: null,
      code: null,
      outcome,
      at: new Date().toISOString(),
      correlation_id: correlationId,
      actor_user_id: null,
    });
  }

  /** A route call by a named actor through its own session, recorded as one step. */
  async function act(
    step: string,
    who: Who,
    operationId: string,
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
  ): Promise<CallResult> {
    const result = await a().call({
      operationId,
      method,
      path: `/api/v1${path}`,
      ...(who.principal === undefined ? {} : { principal: who.principal }),
      ...(method === 'GET' ? {} : { body: body ?? {} }),
    });
    evidence.push({
      method,
      n: evidence.length + 1,
      scenario,
      step,
      actor: who.name,
      operation: operationId,
      status: result.status,
      code: result.code ?? null,
      outcome: result.status < 300 ? 'ok' : `refused ${String(result.code ?? result.status)}`,
      at: new Date().toISOString(),
      correlation_id:
        (result.body.meta as { correlation_id?: string } | undefined)?.correlation_id ??
        result.headers.get('x-correlation-id'),
      actor_user_id: who.userId ?? null,
    });
    return result;
  }
  /** The correlation id a route call answered with (its `meta`, else its header). */
  const correlationOf = (r: CallResult): string =>
    (r.body.meta as { correlation_id?: string } | undefined)?.correlation_id ??
    r.headers.get('x-correlation-id') ??
    '';
  /** Every unsubscribe token the suite minted or forged: none may reach a log (review item 12). */
  const tokens: string[] = [];
  const ok = (r: CallResult, status = 200): void => {
    expect([r.status, r.code], JSON.stringify(r.body)).toEqual([status, undefined]);
  };
  const refused = (r: CallResult, status: number, code: string): void => {
    expect([r.status, r.code], JSON.stringify(r.body)).toEqual([status, code]);
  };
  /** Status and the error block without the request ids of `meta`: what a caller can compare. */
  const answerOf = (r: CallResult) => ({
    status: r.status,
    error: (r.body as { error?: unknown }).error,
  });

  const runContext = (): JobRunContext =>
    Object.freeze({
      signal: new AbortController().signal,
      correlationId: randomUUID(),
      runBoundMs: 60_000,
      boundReached: () => false,
    });
  /** A job run by hand under a fresh correlation (plan D-2); its summary is recorded. */
  async function runJob(
    job: { readonly name: string; run(context: JobRunContext): Promise<unknown> },
    actorKey: string,
    label: string,
  ): Promise<Record<string, unknown>> {
    const context = runContext();
    const result = (await runWithContext({ correlation_id: context.correlationId }, () =>
      job.run(context),
    )) as { outcome: string; summary: Record<string, unknown> };
    note(
      label,
      actorKey,
      job.name,
      `${result.outcome} ${JSON.stringify(result.summary)}`,
      context.correlationId,
    );
    return result.summary;
  }

  const envelopeOf = (row: Record<string, unknown>): Envelope =>
    ({
      event_id: row.id,
      event_type: row.event_type,
      event_version: row.event_version,
      aggregate_type: row.aggregate_type,
      aggregate_id: row.aggregate_id,
      occurred_at: (row.occurred_at as Date).toISOString(),
      recorded_at: (row.recorded_at as Date).toISOString(),
      actor_type: row.actor_type,
      actor_id: row.actor_id,
      market_id: row.market_id,
      correlation_id: row.correlation_id,
      causation_id: row.causation_id,
      payload: row.payload_json,
      metadata: row.metadata_json,
    }) as unknown as Envelope;

  /**
   * This suite's own outbox rows (review item 1: the package database is shared with every other
   * suite of the package, run one file at a time before or after this one). A row is ours when it
   * names one of our people (`user_id`, `recipient_user_id`, `requester_user_id`), or its aggregate is one of our
   * people's notices or campaign recipients, or one of our campaigns or runs. `$1` is the array of
   * our user ids, `$2` the array of our campaign and run ids. Read only.
   */
  const OURS = `(payload_json->>'user_id' = ANY($1::text[])
      OR payload_json->>'recipient_user_id' = ANY($1::text[])
      OR payload_json->>'requester_user_id' = ANY($1::text[])
      OR aggregate_id::text IN (SELECT id::text FROM engagement.notifications WHERE recipient_user_id::text = ANY($1::text[]))
      OR aggregate_id::text IN (SELECT id::text FROM growth.campaign_recipients WHERE recipient_user_id::text = ANY($1::text[]))
      OR aggregate_id::text = ANY($2::text[]))`;
  const pgArray = (values: readonly string[]) => `{${values.join(',')}}`;
  const ourUsers = () => pgArray([...H.values()].map((p) => p.userId));
  const ourCampaigns = () =>
    pgArray([...campaigns.values()].flatMap((c) => [c.id, ...c.runs.map((r) => r.id)]));
  /** Our notices (every channel, every campaign and the transactional ones), by id. */
  const ourNotices = async () =>
    (
      await sql<{ id: string }>(
        'SELECT id::text FROM engagement.notifications WHERE recipient_user_id::text = ANY($1::text[]) ORDER BY id',
        [ourUsers()],
      )
    ).map((r) => r.id);

  /**
   * Hands the outbox rows of the consumer's event type (optionally only those naming `userId`, or
   * only the given ids) to that consumer through `consumeOnce`, oldest first, each validated against
   * its registered contract first (the FIX-VS-012 shape). Returns each outcome.
   */
  async function pump(
    name: string,
    filter: {
      readonly userId?: string;
      readonly ids?: readonly string[];
      readonly except?: readonly string[];
    } = {},
  ): Promise<{ eventId: string; outcome: string }[]> {
    const consumer = consumers.find((c) => c.name === name);
    if (consumer === undefined) throw new Error(`no consumer ${name}`);
    const rows = await sql<Record<string, unknown>>(
      `SELECT * FROM platform.outbox_events
        WHERE event_type = $3 AND event_version = ANY($4::int[])
          AND ($5::text IS NULL OR payload_json->>'user_id' = $5)
          AND ($6::uuid[] IS NULL OR id = ANY($6::uuid[]))
          AND NOT (id = ANY($7::uuid[]))
          AND ${OURS}
        ORDER BY recorded_at, id`,
      [
        ourUsers(),
        ourCampaigns(),
        consumer.eventType,
        `{${consumer.versions.join(',')}}`,
        filter.userId ?? null,
        filter.ids === undefined ? null : `{${filter.ids.join(',')}}`,
        pgArray(filter.except ?? []),
      ],
    );
    const outcomes: { eventId: string; outcome: string }[] = [];
    for (const row of rows) {
      const event = assertValidEvent(contracts, envelopeOf(row));
      const result = await runWithContext(
        continueCorrelation(
          { correlation_id: String(row.correlation_id) },
          { causation_id: event.event_id },
        ),
        () =>
          a().database.transaction((tx) =>
            consumeOnce(tx, { consumer: consumer.name, event }, (claim) =>
              consumer.handle(claim, event),
            ),
          ),
      );
      const outcome = result.outcome === 'applied' ? `applied:${result.result}` : result.outcome;
      outcomes.push({ eventId: event.event_id, outcome });
    }
    note(
      `hand ${String(rows.length)} event(s) to ${name}`,
      name,
      'consumeOnce',
      outcomes.map((o) => o.outcome).join(',') || 'none',
      null,
      rows.map((row) => String(row.correlation_id)),
    );
    return outcomes;
  }
  /** The processed marker of one consumer and event, deleted (plan D-13: a named test-only write). */
  async function dropMarker(name: string, eventId: string): Promise<void> {
    const removed = await sql(
      'DELETE FROM platform.idempotency_records WHERE operation = $1 AND idempotency_key = $2 RETURNING 1',
      [`event-consumer:${name}`, eventId],
    );
    expect(removed).toHaveLength(1);
    note('processed marker deleted (test-only write)', 'test fixture', name, 'deleted');
  }

  const recipientsOf = (runId: string) =>
    sql<RecipientRow>(
      `SELECT id::text, recipient_user_id::text, state, reason_code FROM growth.campaign_recipients
        WHERE campaign_run_id = $1 ORDER BY created_at, id`,
      [runId],
    );
  async function recipient(campaignKey: string, homeownerKey: string): Promise<RecipientRow> {
    const rows = (await recipientsOf(runOf(campaignKey))).filter(
      (r) => r.recipient_user_id === h(homeownerKey).userId,
    );
    expect(rows, `${homeownerKey} in ${campaignKey}`).toHaveLength(1);
    const [row] = rows;
    if (row === undefined) throw new Error('no recipient');
    return row;
  }
  /** Each person's recipient as `state reason`. */
  async function states(campaignKey: string): Promise<Record<string, string>> {
    const rows = await recipientsOf(runOf(campaignKey));
    const byUser = new Map(rows.map((r) => [r.recipient_user_id, r]));
    const out: Record<string, string> = {};
    for (const [key, person] of H) {
      const row = byUser.get(person.userId);
      if (row !== undefined)
        out[key] = `${row.state}${row.reason_code === null ? '' : ` ${row.reason_code}`}`;
    }
    return out;
  }
  const eventsAbout = (type: string, aggregateId: string) =>
    sql<{
      id: string;
      actor_type: string;
      actor_id: string;
      correlation_id: string;
      causation_id: string | null;
      event_version: number;
      payload_json: Record<string, unknown>;
    }>(
      `SELECT id::text, actor_type, actor_id::text, correlation_id::text, causation_id::text,
              event_version, payload_json
         FROM platform.outbox_events WHERE event_type = $1 AND aggregate_id = $2 ORDER BY recorded_at, id`,
      [type, aggregateId],
    );
  const auditOf = (action: string, resourceId: string) =>
    sql<{
      actor_type: string;
      actor_id: string;
      reason: string | null;
      after_summary: Record<string, unknown> | null;
      correlation_id: string | null;
    }>(
      `SELECT actor_type, actor_id::text, reason, after_summary, correlation_id::text
         FROM platform.audit_events WHERE action = $1 AND resource_id = $2 ORDER BY occurred_at, audit_id`,
      [action, resourceId],
    );
  const noticesOf = (userId: string) =>
    sql<NoticeRow>(
      `SELECT id::text, recipient_user_id::text, state, channel, final_reason,
              related_record_id::text, source_event_id::text
         FROM engagement.notifications WHERE recipient_user_id = $1 ORDER BY created_at, channel, id`,
      [userId],
    );
  async function noticeOf(homeownerKey: string, channel = 'IN_APP'): Promise<NoticeRow> {
    const rows = (await noticesOf(h(homeownerKey).userId)).filter((n) => n.channel === channel);
    expect(rows, `${homeownerKey}'s ${channel} notices`).toHaveLength(1);
    const [row] = rows;
    if (row === undefined) throw new Error('no notice');
    return row;
  }
  /** The Growth outbox rows of a run: the counts of each event type. */
  async function sendRequestsOf(campaignKey: string): Promise<string[]> {
    const rows = await sql<{ user_id: string }>(
      `SELECT payload_json->>'recipient_user_id' AS user_id FROM platform.outbox_events
        WHERE event_type = $1 AND payload_json->>'campaign_run_id' = $2 ORDER BY recorded_at, id`,
      [EV.SEND_REQUESTED, runOf(campaignKey)],
    );
    const names = new Map([...H].map(([key, p]) => [p.userId, key]));
    return rows.map((r) => names.get(r.user_id) ?? r.user_id);
  }

  /** A digest of every row of each table of `schemas` (plan D-9: the service-record fingerprint). */
  async function fingerprint(
    schemas: readonly string[],
    except: readonly string[] = [],
  ): Promise<Record<string, string>> {
    const tables = await sql<{ name: string; schema: string }>(
      `SELECT format('%I.%I', schemaname, relname) AS name, schemaname AS schema
         FROM pg_stat_user_tables WHERE schemaname = ANY($1::text[]) ORDER BY 1`,
      [`{${schemas.join(',')}}`],
    );
    const out: Record<string, string> = {};
    for (const table of tables) {
      if (except.includes(table.name)) continue;
      // the names come from the catalog, never from input
      const [row] = await sql<{ digest: string }>(
        `SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS digest FROM ${table.name} t`,
      );
      out[table.name] = row?.digest ?? '';
    }
    return out;
  }

  // ---- people and places ---------------------------------------------------------------------
  async function assignRole(userId: string, roleKey: string): Promise<void> {
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = $2 RETURNING id",
      [userId, roleKey],
    );
  }
  async function staffMember(name: string, roleKey: string): Promise<Person> {
    const user = await activeUser(a());
    await assignRole(user.userId, roleKey);
    return { name, principal: user.principal, userId: user.userId };
  }
  const addressIn = (zip: string, n: number) => ({
    ...ADDRESS,
    line1: `${String(100 + n)} Fixture Heron Lane`,
    postal_code: zip,
  });
  let addressCount = 0;
  async function addProperty(person: Homeowner, key: RegionKey): Promise<void> {
    addressCount += 1;
    const zip = key === 'R1' ? ADDRESS.postal_code : REGION_ZIPS[key];
    const made = await createPropertyCall(a(), person.principal, person.householdId, {
      address: addressIn(zip, addressCount),
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const propertyId = String(made.data.property_id);
    await grantHousehold(a(), propertyId, person.householdId);
    person.properties.set(key, propertyId);
  }
  async function newHomeowner(key: string, regions: readonly RegionKey[]): Promise<Homeowner> {
    const made = await homeowner(a());
    const person: Homeowner = {
      name: key,
      principal: made.principal,
      userId: made.userId,
      householdId: made.householdId,
      properties: new Map(),
    };
    for (const r of regions) await addProperty(person, r);
    H.set(key, person);
    return person;
  }
  /** Marketing consent and the marketing preference on each channel, through the person's own routes. */
  async function contact(
    key: string,
    choice: { consent: boolean; inApp?: boolean; email?: boolean },
  ): Promise<void> {
    const person = h(key);
    if (choice.consent) {
      ok(
        await act(
          `${key} grants marketing consent`,
          person,
          'grantConsent',
          'POST',
          '/me/consents/marketing/grant',
        ),
      );
    }
    for (const [channel, enabled] of [
      ['in_app', choice.inApp],
      ['email', choice.email],
    ] as const) {
      if (enabled === undefined) continue;
      await preference(key, channel, enabled);
    }
  }
  async function preference(key: string, channel: 'in_app' | 'email', enabled: boolean) {
    ok(
      await act(
        `${key} switches ${channel} marketing ${enabled ? 'on' : 'off'}`,
        h(key),
        'updateCommunicationPreference',
        'PUT',
        `/me/communication-preferences/${channel}/marketing`,
        { enabled },
      ),
    );
  }
  async function withdraw(key: string): Promise<void> {
    ok(
      await act(
        `${key} withdraws marketing consent`,
        h(key),
        'withdrawConsent',
        'POST',
        '/me/consents/marketing/withdraw',
      ),
    );
  }

  /** The Home geography routes: coverage, then open (plan D-4). */
  async function coverAndOpen(key: RegionKey, zip: string): Promise<void> {
    const listed = await act('S-A lists the markets', sA, 'listMarkets', 'GET', '/manage/markets');
    ok(listed);
    const found = (
      listed.data.markets as {
        service_regions: {
          service_region_id: string;
          version: number;
          status: string;
          postal_codes: string[];
        }[];
      }[]
    )
      .flatMap((m) => m.service_regions)
      .find((r) => r.service_region_id === regionOf(key));
    if (found === undefined) throw new Error(`region ${key} not listed`);
    const covered = await act(
      `S-A covers ${key}`,
      sA,
      'updateServiceRegionCoverage',
      'POST',
      `/manage/service-regions/${found.service_region_id}/coverage`,
      {
        expected_version: found.version,
        postal_codes: [...new Set([...found.postal_codes, zip])],
      },
    );
    ok(covered);
    if (found.status !== 'OPEN') {
      ok(
        await act(
          `S-A opens ${key}`,
          sA,
          'openServiceRegion',
          'POST',
          `/manage/service-regions/${found.service_region_id}/open`,
          { expected_version: covered.data.version },
        ),
      );
    }
  }

  // ---- campaigns (the FIX-GROW-002 staff routes) ------------------------------------------------
  const G = '/manage/growth';
  const campaignOf = (r: CallResult) => r.data as unknown as CampaignView;
  /** S-A builds and validates a campaign; `versionBy` writes its version (S-C for C1, plan D-6). */
  async function build(
    key: string,
    regionKey: RegionKey,
    channels: readonly ('IN_APP' | 'EMAIL')[],
    versionBy: Person = sA,
  ): Promise<CampaignView> {
    const segment = async (body: Record<string, unknown>) => {
      const r = await act(
        `S-A creates a segment of ${key}`,
        sA,
        'createSegment',
        'POST',
        `${G}/segments`,
        {
          ...body,
          reason: REASON,
        },
      );
      ok(r, 201);
      return r.data.audience_definition_id as string;
    };
    const [first, ...rest] = channels;
    const audienceId = await segment({
      audience_display_name: `VS011 fixture audience ${key}`,
      attribute: 'COMMUNICATION_PREFERENCE',
      attribute_value: first,
    });
    for (const channel of rest) {
      await segment({
        audience_definition_id: audienceId,
        attribute: 'COMMUNICATION_PREFERENCE',
        attribute_value: channel,
      });
    }
    await segment({
      audience_definition_id: audienceId,
      attribute: 'OPEN_SERVICE_REGION',
      attribute_value: regionOf(regionKey),
    });
    const created = await act(
      `S-A creates ${key}`,
      sA,
      'createCampaign',
      'POST',
      `${G}/campaigns`,
      {
        campaign_type: CAMPAIGN_TYPE,
        display_name: `VS011 fixture campaign ${key}`,
        reason: REASON,
      },
    );
    ok(created, 201);
    let view = campaignOf(created);
    const versioned = await act(
      `${versionBy.name} writes the version of ${key}`,
      versionBy,
      'createCampaignVersion',
      'POST',
      `${G}/campaigns/${view.id}/versions`,
      { audience_definition_id: audienceId, expected_version: view.version, reason: REASON },
    );
    ok(versioned, 201);
    view = campaignOf(versioned);
    const validated = await act(
      `S-A validates ${key}`,
      sA,
      'validateCampaign',
      'POST',
      `${G}/campaigns/${view.id}/validation`,
      { campaign_version_id: view.versions[0]?.id, expected_version: view.version, reason: REASON },
    );
    ok(validated);
    view = campaignOf(validated);
    campaigns.set(key, view);
    return view;
  }
  const schedule = (key: string, who: Who, step: string) =>
    act(step, who, 'scheduleCampaign', 'POST', `${G}/campaigns/${campaign(key).id}/schedule`, {
      campaign_version_id: campaign(key).versions[0]?.id,
      scheduled_for: SCHEDULED_FOR,
      expected_version: campaign(key).version,
      reason: REASON,
    });
  async function approve(key: string, who: Person = sB): Promise<void> {
    const r = await schedule(key, who, `${who.name} approves ${key}`);
    ok(r);
    campaigns.set(key, campaignOf(r));
  }
  async function start(key: string, who: Person = sB): Promise<void> {
    const r = await act(
      `${who.name} starts ${key}`,
      who,
      'startCampaignRun',
      'POST',
      `${G}/campaigns/${campaign(key).id}/run`,
      { expected_version: campaign(key).version, reason: REASON },
    );
    ok(r);
    campaigns.set(key, campaignOf(r));
  }
  async function complete(key: string, who: Person = sB, reason = REASON): Promise<void> {
    const read = await act(
      `${who.name} reads ${key}`,
      who,
      'getCampaign',
      'GET',
      `${G}/campaigns/${campaign(key).id}`,
    );
    ok(read);
    const r = await act(
      `${who.name} completes ${key}`,
      who,
      'completeCampaign',
      'POST',
      `${G}/campaigns/${campaign(key).id}/completion`,
      { expected_version: campaignOf(read).version, reason },
    );
    ok(r);
    campaigns.set(key, campaignOf(r));
    expect(campaign(key).state).toBe('COMPLETED');
  }
  /** Builds, approves (S-B) and starts a campaign whose candidates are `cast` in `regionKey`. */
  async function launch(
    key: string,
    regionKey: RegionKey,
    cast: readonly string[],
    channels: readonly ('IN_APP' | 'EMAIL')[] = ['IN_APP'],
    starter: Person = sB,
  ): Promise<void> {
    candidateLists.set(
      regionOf(regionKey),
      cast.map((k) => ({
        userId: h(k).userId,
        propertyId: h(k).properties.get(regionKey) ?? null,
      })),
    );
    await build(key, regionKey, channels);
    await approve(key);
    await start(key, starter);
  }

  /** The in-app channel stand-in (plan D-3 f; FIX-VS-010 test 4): the send, then the answer. */
  async function standIn(noticeId: string, outcome: string): Promise<void> {
    const sent = await inTx((tx) =>
      engagementApp.commands.sendMessage(tx, {
        actor: SENDER,
        operationId: randomUUID(),
        notificationId: noticeId,
      }),
    );
    await inTx((tx) =>
      engagementApp.commands.recordDeliveryStatus(tx, {
        actor: SENDER,
        operationId: randomUUID(),
        notificationId: noticeId,
        deliveryAttemptId: sent.data.delivery_attempt_id,
        outcome,
      }),
    );
    note(
      `channel stand-in answers ${outcome}`,
      FIXTURE.standIn,
      'sendMessage + recordDeliveryStatus',
      outcome,
    );
  }

  /** Removes the run's BullMQ keys so the real worker starts from an empty queue. */
  const queueKeys = async (): Promise<void> => {
    const connection = createQueueConnection({
      config: { REDIS_URL: new SecretValue(redisUrl()) },
      logger: createLogger({
        identity: { ...WORKER_IDENTITY, service_name: 'fixora-api' },
        sink: createMemorySink(),
      }),
    });
    try {
      const keys = await connection.client.keys('fixora:development:queue:*');
      if (keys.length > 0) await connection.client.del(...keys);
    } finally {
      await connection.close();
    }
  };

  async function activatePolicy(
    policyName: string,
    values: Record<string, unknown>,
  ): Promise<void> {
    const risk = a().risk.commands;
    const created = await inTx((tx) =>
      risk.createPolicyVersion(tx, {
        policyName,
        scope: {},
        values,
        effectiveFrom: null,
        effectiveTo: null,
        actor: creator,
      }),
    );
    const validated = await inTx((tx) =>
      risk.validatePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: created.version,
        actor: creator,
      }),
    );
    const approved = await inTx((tx) =>
      risk.approvePolicyVersion(tx, {
        versionId: created.policy_version_id,
        expectedVersion: validated.version,
        reason: 'fixture version for the FIX-VS-011 proof',
        environment: 'staging',
        approverIsSoleHolder: false,
        actor: approver,
      }),
    );
    await inTx((tx) =>
      risk.activatePolicyVersion(tx, {
        environment: 'development' as const,
        versionId: approved.policy_version_id,
        expectedVersion: approved.version,
        reason: 'fixture version for the FIX-VS-011 proof',
        actor: approver,
      }),
    );
  }

  /** A homeowner books from a fresh published result on their R1 property (the FIX-VS-004 fixtures). */
  async function serviceRequest(step: string): Promise<string> {
    const owner = diagnosis.actors.owner;
    const who: Who = { name: 'H1', principal: owner.principal, userId: owner.userId ?? '' };
    const published = await publishedCase(a(), diagnosis, undefined, 'PLUMBING');
    note(
      'reviewer concludes a case with a result (fixture)',
      'diagnostic reviewer',
      'concludeHeldCaseWithResult',
      'published',
    );
    const offer = await act(
      'H1 reads the booking offer',
      who,
      'getBookingOffer',
      'GET',
      `/booking/offer?property_id=${diagnosis.propertyId}&diagnostic_case_id=${published.caseId}`,
    );
    ok(offer);
    const blocks =
      (
        offer.data.booking_offer as {
          allowed_windows: { starts_at: string; ends_at: string }[];
        } | null
      )?.allowed_windows ?? [];
    const window =
      blocks.find((b) => Date.parse(b.starts_at) >= Date.now() + 2 * DAY) ?? blocks.at(-1);
    if (window === undefined) throw new Error('no offered block');
    const booked = await act(step, who, 'createServiceRequest', 'POST', '/service-requests', {
      property_id: diagnosis.propertyId,
      diagnostic_case_id: published.caseId,
      trade_code: 'PLUMBING',
      urgency: 'STANDARD',
      availability_windows: [{ starts_at: window.starts_at, ends_at: window.ends_at }],
    });
    ok(booked, 201);
    return (booked.data.request as { id: string }).id;
  }

  // =================================================================================================
  beforeAll(async () => {
    if (unsubscribeLinks === undefined) throw new Error('no test keyring');
    await queueKeys();
    api = await startIdentityApi({
      fulfillmentReal: {},
      declared: createDeclaredPolicies([
        {
          definition: technicianCompliancePolicy,
          contextSchema: technicianComplianceContextSchema,
        },
        ...FULFILLMENT_POLICY_DEFINITIONS,
      ]),
      sessions: {
        'one-factor': {
          authenticatedAt: minutes(1),
          factors: ['email_code'],
          emailVerified: false,
          sessionStartedAt: minutes(1),
        },
        'not-recent': {
          authenticatedAt: minutes(20),
          factors: ['email_code', 'totp'],
          emailVerified: false,
          sessionStartedAt: minutes(30),
        },
      },
      engagementUnsubscribeLinks: unsubscribeLinks,
    });
    diagnosis = await setUpDiagnosisActors(a()); // the real Authorizer from here on
    sA = await staffMember('S-A', 'platform_admin');
    sB = await staffMember('S-B', 'platform_admin');
    sC = await staffMember('S-C', 'platform_admin');
    sD = await staffMember('S-D', 'ops_agent');

    // the regions (plan D-4): R1 the seeded region over the fixture ZIP; R2 to R6 fixture regions
    const [seeded] = await sql<{ id: string; market_id: string }>(
      'SELECT id::text, market_id::text FROM home.service_regions ORDER BY created_at, id LIMIT 1',
    );
    if (seeded === undefined) throw new Error('no seeded region');
    region.set('R1', seeded.id);
    for (const key of Object.keys(REGION_ZIPS) as (keyof typeof REGION_ZIPS)[]) {
      const id = randomUUID();
      // no route creates a region: the row is inserted CLOSED (test-only write, section 9), then
      // covered and opened through the Home routes
      await sql(
        `INSERT INTO home.service_regions (id, market_id, display_name, status) VALUES ($1, $2, $3, 'CLOSED') RETURNING id`,
        [id, seeded.market_id, `VS011 fixture region ${key}`],
      );
      region.set(key, id);
    }
    await coverAndOpen('R1', ADDRESS.postal_code);
    for (const [key, zip] of Object.entries(REGION_ZIPS)) await coverAndOpen(key as RegionKey, zip);

    // the FIX-VS-004 booking fixtures for the conversion and service-request legs (D-9, D-11)
    await activatePolicy('fulfillment.scheduling', {
      bookableTradeCodes: ['PLUMBING'],
      arrivalWindowMinutes: 120,
      leadDays: 1,
      horizonDays: 14,
      maxReschedulesPerSide: 2,
    });
    await activatePolicy('fulfillment.booking-blocks', {
      morningStartMinute: 480,
      morningEndMinute: 720,
      afternoonStartMinute: 720,
      afternoonEndMinute: 1020,
      offeredWeekdays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
    });
    // the trade, entered by staff through FIX-SUP-006's route (review item 7: no SQL); an earlier
    // suite in this database may have entered it already
    const trade = await act(
      'S-A enters the PLUMBING trade',
      sA,
      'createTrade',
      'POST',
      '/manage/trades',
      {
        trade_code: 'PLUMBING',
      },
    );
    expect([201, 409], JSON.stringify(trade.body)).toContain(trade.status);

    // the cast (plan D-6): H1 is the diagnosis owner (a household and an R1 property already)
    const owner = diagnosis.actors.owner;
    if (owner.principal === undefined || owner.userId === undefined) throw new Error('no owner');
    H.set('H1', {
      name: 'H1',
      principal: owner.principal,
      userId: owner.userId,
      householdId: diagnosis.householdId,
      properties: new Map([['R1', diagnosis.propertyId]]),
    });
    for (const key of [
      'H2',
      'H3',
      'H4a',
      'H4b',
      'H4c',
      'H4d',
      'H4u',
      'H5',
      'H6',
      'H7',
      'H7p',
      'H7d',
      'H10',
      'H11',
    ]) {
      await newHomeowner(key, ['R1']);
    }
    await newHomeowner('H8', ['R1', 'R3', 'R4']);
    await newHomeowner('H9', []);
    for (const key of ['G1', 'G2', 'G3']) await newHomeowner(key, ['R2']);
    await newHomeowner('H12', ['R5']);
    await newHomeowner('H13', ['R6']);
    for (const key of [...H.keys()]) {
      if (key === 'H9') continue;
      if (key === 'H2') continue; // never granted consent; preference NOT_SET
      if (key === 'H3') await contact(key, { consent: true, inApp: false });
      else if (key === 'H13') await contact(key, { consent: true, inApp: true, email: true });
      else await contact(key, { consent: true, inApp: true });
    }
    // the fixtures' answers per person (D-3 c, d); H6 is over the cap at evaluation
    for (const key of H.keys()) {
      growthFrequency.set(h(key).userId, key === 'H6' ? 'DENY' : 'PERMIT');
      engagementPolicy.set(h(key).userId, 'PERMIT');
    }
    // C2's one requested send meets the Engagement policy placeholder (null: undecided)
    engagementPolicy.set(h('G1').userId, null);
    engagementPolicy.set(h('G2').userId, null);
    engagementPolicy.set(h('G3').userId, null);

    // the in-app promotional wording, written by a platform administrator (D-5)
    ok(
      await act(
        'S-A writes the in-app promotional template',
        sA,
        'createMessageTemplateVersion',
        'POST',
        '/manage/message-template-versions',
        {
          template_key: TEMPLATE_KEY,
          channel: 'IN_APP',
          subject: 'A seasonal reminder',
          body: WORDING,
        },
      ),
      201,
    );

    // the worker sides in this process (D-2), over the real adapters where one exists
    const identityFacade = createCustomerIdentityFacade({ database: a().decision });
    const homeFacade = createHomeIntelligenceFacade({ database: a().decision });
    const ports: GrowthPorts = Object.freeze({
      contact: createMarketingContactAdapter(identityFacade),
      region: createPropertyRegionAdapter({
        getProperty: (propertyId: string) => a().home.queries.getProperty(propertyId),
        listServiceRegions: () => homeFacade.listServiceRegions(),
      }),
      frequency,
      // no staff command runs in a worker
      staffGrants: Object.freeze({
        lockApproverGrant: () => Promise.resolve(false),
        proposerStillEligible: () => Promise.resolve(false),
      }),
    });
    // the real lookup of Marketplace Fulfillment on the decision pool, as the worker composes it
    const serviceRequests = createServiceRequestPropertyAdapter(
      composeFulfillmentApplication({ database: a().decision, logger, outbox }).lookups,
    );
    const growthWith = (pageSize: number, bound: boolean) =>
      createGrowthWorker({
        database: a().database,
        logger,
        outbox,
        ports,
        ...(bound ? { consentFreshness } : {}),
        jobs: validateGrowthJobSettings({ intervalMs: 60_000, runBoundMs: 45_000, pageSize }),
        audienceCandidates: candidates,
        serviceRequests,
      });
    growth = growthWith(100, true);
    growthHeld = growthWith(100, false);
    growthPaged = growthWith(1, true);
    const delivery = validateDeliverySettings(
      { intervalMs: 60_000, runBoundMs: 45_000, pageSize: 100 },
      {
        maxAttempts: 3,
        settingsVersion: 1,
        backoffBaseMs: 60_000,
        backoffMaxMs: 900_000,
        staleSentAfterMs: 900_000,
      },
    );
    const engagementDeps = {
      database: a().database,
      logger,
      outbox,
      contactFacts: createContactFactsAdapter(identityFacade),
      promotionalPolicy,
      promotionalDelivery: 'TEST' as const,
      emailSwitchOn,
      marketingOptOut: createMarketingOptOutAdapter({
        recordMarketingOptOut: (actor, userId, request) =>
          a().database.transaction((tx) =>
            a().application.commands.recordMarketingOptOut(tx, {
              actor,
              userId,
              operationId: request.operationId,
              occurredAt: request.occurredAt,
            }),
          ),
      }),
    };
    engagement = createEngagementWorker({
      ...engagementDeps,
      jobs: delivery.jobs,
      retry: delivery.retry,
    });
    engagementApp = composeEngagementApplication(engagementDeps);
    consumers = [
      ...growth.consumers,
      ...growth.sendOutcomeConsumers,
      ...growth.factConsumers,
      ...engagement.consumers,
      ...createOperationsCaseIntake({ outbox, logger }).consumers,
    ];
    worker = createWorkerProcess({ databaseUrl: testDatabaseUrl(), redisUrl: redisUrl() });
    testModeWorker = createWorkerProcess({
      databaseUrl: testDatabaseUrl(),
      redisUrl: redisUrl(),
      env: { ENGAGEMENT_PROMOTIONAL_DELIVERY: 'test' },
    });
  }, 300_000);

  afterAll(async () => {
    try {
      await worker?.stop();
      await testModeWorker?.stop();
    } finally {
      await api?.close();
      await queueKeys();
    }
  });

  // =================================================================================================
  test('1. staff build C1; the version author and the drafter cannot approve; a second person approves and starts it; each step audited', async () => {
    scenario = '1 build and approve';
    await build('C1', 'R1', ['IN_APP'], sC);
    candidateLists.set(
      regionOf('R1'),
      [...H.keys()]
        .filter((k) => h(k).properties.has('R1') && k !== 'H9')
        .map((k) => ({ userId: h(k).userId, propertyId: h(k).properties.get('R1') ?? null })),
    );
    const id = campaign('C1').id;
    const growthRows = async () =>
      JSON.stringify(
        await sql(
          `SELECT (SELECT count(*) FROM growth.campaigns WHERE id = $1 AND state = 'VALIDATED') AS c,
                  (SELECT count(*) FROM growth.campaign_runs WHERE campaign_id = $1) AS runs,
                  (SELECT count(*) FROM platform.audit_events) AS audit,
                  (SELECT count(*) FROM platform.outbox_events) AS events`,
          [id],
        ),
      );
    const before = await growthRows();
    // the author of C1's version (S-C) and the drafter and validator (S-A, with a recorded reason
    // naming the single-approver carve-out) are refused alike, nothing written
    refused(
      await schedule('C1', sC, 'S-C (version author) approves C1'),
      422,
      'GROWTH_APPROVER_IS_DRAFTER',
    );
    const own = await act(
      'S-A (drafter and validator) approves C1 citing a single approver',
      sA,
      'scheduleCampaign',
      'POST',
      `${G}/campaigns/${id}/schedule`,
      {
        campaign_version_id: campaign('C1').versions[0]?.id,
        scheduled_for: SCHEDULED_FOR,
        expected_version: campaign('C1').version,
        reason: 'VS011 fixture: the only administrator on call approves (OD-W9-06 carve-out)',
      },
    );
    refused(own, 422, 'GROWTH_APPROVER_IS_DRAFTER');
    refused(
      await schedule(
        'C1',
        { ...sB, principal: sessionAs(sB.principal, 'not-recent') },
        'S-B approves C1 with a stale sign-in',
      ),
      401,
      'AUTH_RECENT_SIGN_IN_REQUIRED',
    );
    expect(await growthRows()).toBe(before);
    await approve('C1');
    expect(campaign('C1')).toMatchObject({ state: 'SCHEDULED', approved_by_user_id: sB.userId });
    const scheduledRows = async () =>
      JSON.stringify(
        await sql(
          `SELECT (SELECT state FROM growth.campaigns WHERE id = $1) AS state,
                  (SELECT version FROM growth.campaigns WHERE id = $1) AS version,
                  (SELECT count(*) FROM growth.campaign_runs WHERE campaign_id = $1) AS runs,
                  (SELECT count(*) FROM platform.audit_events) AS audit,
                  (SELECT count(*) FROM platform.outbox_events) AS events`,
          [id],
        ),
      );
    const beforeStale = await scheduledRows();
    refused(
      await act(
        'S-B starts C1 with a stale sign-in',
        { ...sB, principal: sessionAs(sB.principal, 'not-recent') },
        'startCampaignRun',
        'POST',
        `${G}/campaigns/${id}/run`,
        {
          expected_version: campaign('C1').version,
          reason: REASON,
        },
      ),
      401,
      'AUTH_RECENT_SIGN_IN_REQUIRED',
    );
    expect(await scheduledRows()).toBe(beforeStale);
    await start('C1');
    expect(campaign('C1').state).toBe('RUNNING');
    // every staff step audited by its actor with its reason (D-14)
    const trail = await sql<{ action: string; actor_id: string; reason: string | null }>(
      "SELECT action, actor_id::text, reason FROM platform.audit_events WHERE resource_id = $1 AND action LIKE 'growth.campaign.%' ORDER BY occurred_at, audit_id",
      [id],
    );
    expect(trail.map((r) => [r.action, r.actor_id])).toEqual([
      ['growth.campaign.created', sA.userId],
      ['growth.campaign.version_created', sC.userId],
      ['growth.campaign.validated', sA.userId],
      ['growth.campaign.approved', sB.userId],
      ['growth.campaign.run_started', sB.userId],
    ]);
    for (const row of trail) expect(row.reason).toBe(REASON);
    // the three Growth events, once each, under the call's correlation by the person
    for (const type of [EV.CREATED, EV.SCHEDULED, EV.RUN_STARTED]) {
      const rows = await eventsAbout(type, id);
      expect(
        rows.map((r) => [r.actor_type, r.actor_id]),
        type,
      ).toEqual([['user', type === EV.CREATED ? sA.userId : sB.userId]]);
    }
  }, 120_000);

  // =================================================================================================
  test('2. evaluation of C1: no consent, preference off and over the cap are suppressed with their reason, event and audit row; the rest are ELIGIBLE (a suppressed address included)', async () => {
    scenario = '2 evaluation';
    // H5: a staff suppression (scope ALL, the only scope the route writes) before Growth reads anyone
    const made = await act(
      'S-B suppresses H5 on in-app',
      sB,
      'createSuppression',
      'POST',
      '/manage/suppressions',
      {
        user_id: h('H5').userId,
        channel: 'IN_APP',
        reason_code: 'VS011_FIXTURE_STAFF_SUPPRESSION',
      },
    );
    ok(made, 201);
    const suppressionId = String(made.data.id ?? made.data.suppression_id);
    expect(
      (await auditOf('engagement.suppression.created', suppressionId)).map((x) => [
        x.actor_type,
        x.actor_id,
        x.correlation_id,
      ]),
    ).toEqual([['user', sB.userId, evidence.at(-1)?.correlation_id]]);
    await runJob(growth.evaluateCampaignAudienceJob, JOB.evaluate, 'the audience job evaluates C1');
    // C1's own outcome (the job also visits any other suite's running campaign in this database)
    expect(
      (
        await sql<{ state: string }>('SELECT state FROM growth.campaigns WHERE id = $1', [
          campaign('C1').id,
        ])
      )[0]?.state,
    ).toBe('RUNNING');
    expect(await auditOf('growth.campaign.run_failed', campaign('C1').id)).toEqual([]);
    expect(await states('C1')).toEqual({
      H1: 'ELIGIBLE',
      H2: 'SUPPRESSED CONSENT_NOT_GRANTED',
      H3: 'SUPPRESSED PREFERENCE_OPTED_OUT',
      H4a: 'ELIGIBLE',
      H4b: 'ELIGIBLE',
      H4c: 'ELIGIBLE',
      H4d: 'ELIGIBLE',
      H4u: 'ELIGIBLE',
      H5: 'ELIGIBLE',
      H6: 'SUPPRESSED FREQUENCY_LIMIT_REACHED',
      H7: 'ELIGIBLE',
      H7p: 'ELIGIBLE',
      H7d: 'ELIGIBLE',
      H8: 'ELIGIBLE',
      H10: 'ELIGIBLE',
      H11: 'ELIGIBLE',
    });
    const evaluator = systemActorId(JOB.evaluate);
    for (const [key, reason] of [
      ['H2', 'CONSENT_NOT_GRANTED'],
      ['H3', 'PREFERENCE_OPTED_OUT'],
      ['H6', 'FREQUENCY_LIMIT_REACHED'],
    ] as const) {
      const r = await recipient('C1', key);
      const events = await eventsAbout(EV.SUPPRESSED, r.id);
      expect(
        events.map((e) => [e.actor_id, e.payload_json.reason_code]),
        key,
      ).toEqual([[evaluator, reason]]);
      expect(await eventsAbout(EV.SEND_REQUESTED, r.id)).toEqual([]);
      const audit = await auditOf('growth.recipient.suppress_recipient', r.id);
      expect(
        audit.map((x) => [x.actor_id, x.after_summary?.reason_code]),
        key,
      ).toEqual([[evaluator, reason]]);
    }
    // H6's audit row carries the fixture decision it was suppressed on (specification section 14)
    const h6 = await auditOf(
      'growth.recipient.suppress_recipient',
      (await recipient('C1', 'H6')).id,
    );
    expect(h6[0]?.after_summary?.frequency_policy).toMatchObject({
      policy_name: FIXTURE.frequency,
      policy_version: 1,
      decision: 'DENY',
    });
    for (const key of ['H1', 'H5', 'H8']) {
      const r = await recipient('C1', key);
      expect(
        (await eventsAbout(EV.ELIGIBLE, r.id)).map((e) => e.actor_id),
        key,
      ).toEqual([evaluator]);
    }
  }, 120_000);

  // =================================================================================================
  test('3. between evaluation and send: a withdrawal handed to the consumer, a withdrawal the send recheck finds first, a preference switched off and a frequency answer changed are each suppressed; without a bound nothing moves; then exactly the eligible get a send request', async () => {
    scenario = '3 recheck before send';
    // H4a: the withdrawal's CONSENT_WITHDRAWN alone reaches Growth's consumer before the send job
    await withdraw('H4a');
    const handed = await pump(CONSUMER.consentWithdrawn, { userId: h('H4a').userId });
    expect(handed.map((x) => x.outcome)).toEqual(['applied:applied']);
    // H4b withdraws; none of its events is handed over before the send job
    await withdraw('H4b');
    // H4c switches marketing off without withdrawing; its event is not handed over
    await preference('H4c', 'in_app', false);
    // H4d is over the cap now; H4u's frequency answer is undecided (the OD-W9-05 placeholder)
    growthFrequency.set(h('H4d').userId, 'DENY');
    growthFrequency.set(h('H4u').userId, 'UNDECIDED');
    note('frequency fixture: H4d DENY, H4u UNDECIDED', FIXTURE.frequency, 'fixture', 'switched');
    expect((await states('C1')).H4a).toBe('SUPPRESSED CONSENT_NOT_GRANTED');
    const h4a = await recipient('C1', 'H4a');
    expect(
      (await auditOf('growth.recipient.suppress_recipient', h4a.id)).map((x) => [
        x.actor_id,
        x.after_summary?.reason_code,
      ]),
    ).toEqual([[systemActorId(CONSUMER.consentWithdrawn), 'CONSENT_NOT_GRANTED']]);

    // without a consent-read freshness bound (every composition on main): held, nothing moves
    const before = await states('C1');
    const eventsBefore = await sql<{ n: number }>(
      'SELECT count(*)::int AS n FROM platform.outbox_events',
    );
    // the job holds each running campaign that has an ELIGIBLE recipient: C1, and any other
    // suite's campaign in this database that has one (counted, not assumed)
    const holdable = await sql<{ id: string }>(
      `SELECT DISTINCT c.id::text FROM growth.campaigns c
         JOIN growth.campaign_runs r ON r.campaign_id = c.id
         JOIN growth.campaign_recipients p ON p.campaign_run_id = r.id
        WHERE c.state = 'RUNNING' AND p.state = 'ELIGIBLE'`,
    );
    expect(holdable.map((x) => x.id)).toContain(campaign('C1').id);
    const held = await runJob(
      growthHeld.processCampaignRecipientsJob,
      JOB.process,
      'the send job without a bound',
    );
    expect(held).toMatchObject({ held: holdable.length, changed: 0, failed: 0 });
    expect(await states('C1')).toEqual(before);
    expect(await sql('SELECT count(*)::int AS n FROM platform.outbox_events')).toEqual(
      eventsBefore,
    );

    // with the fixture bound: the recheck reads each person again
    const summary = await runJob(
      growth.processCampaignRecipientsJob,
      JOB.process,
      'the send job with the fixture bound',
    );
    expect(summary).toMatchObject({ failed: 0, held: 0 });
    expect(await states('C1')).toMatchObject({
      H4a: 'SUPPRESSED CONSENT_NOT_GRANTED',
      H4b: 'SUPPRESSED CONSENT_NOT_GRANTED',
      H4c: 'SUPPRESSED PREFERENCE_OPTED_OUT',
      H4d: 'SUPPRESSED FREQUENCY_LIMIT_REACHED',
      H4u: 'SUPPRESSED FREQUENCY_POLICY_UNDECIDED',
    });
    const sender = systemActorId(JOB.process);
    for (const [key, reason] of [
      ['H4b', 'CONSENT_NOT_GRANTED'],
      ['H4c', 'PREFERENCE_OPTED_OUT'],
      ['H4d', 'FREQUENCY_LIMIT_REACHED'],
      ['H4u', 'FREQUENCY_POLICY_UNDECIDED'],
    ] as const) {
      const r = await recipient('C1', key);
      expect(
        (await eventsAbout(EV.SUPPRESSED, r.id)).map((e) => [
          e.actor_id,
          e.payload_json.reason_code,
        ]),
        key,
      ).toEqual([[sender, reason]]);
      expect(
        (await auditOf('growth.recipient.suppress_recipient', r.id)).map((x) => [
          x.actor_id,
          x.after_summary?.reason_code,
        ]),
        key,
      ).toEqual([[sender, reason]]);
      expect(await eventsAbout(EV.SEND_REQUESTED, r.id), key).toEqual([]);
    }
    // only the eligible get a send request; H5 (suppressed at Engagement) too: deviation L2
    expect((await sendRequestsOf('C1')).sort()).toEqual(
      ['H1', 'H5', 'H7', 'H7p', 'H7d', 'H8', 'H10', 'H11'].sort(),
    );
    for (const key of ['H1', 'H5', 'H7', 'H7p', 'H7d', 'H8', 'H10', 'H11']) {
      expect((await states('C1'))[key], key).toBe('SEND_REQUESTED');
    }
    const h1 = await recipient('C1', 'H1');
    const requestAudit = await auditOf('growth.recipient.request_send', h1.id);
    expect(requestAudit.map((x) => x.actor_id)).toEqual([sender]);
    expect(requestAudit[0]?.after_summary?.consent_checked_at).toEqual(expect.any(String));

    // the late consumers change nothing: H4b's and H4c's events, and H4a's preference event
    const late = [
      ...(await pump(CONSUMER.consentWithdrawn, { userId: h('H4b').userId })),
      ...(await pump(CONSUMER.preferenceChanged, { userId: h('H4b').userId })),
      ...(await pump(CONSUMER.preferenceChanged, { userId: h('H4c').userId })),
      ...(await pump(CONSUMER.preferenceChanged, { userId: h('H4a').userId })),
    ];
    // H4b's withdrawal (1), and the preference events of H4b, H4c and H4a: each switched marketing
    // on in-app at setup and off once since (the withdrawal or the switch), 2 each
    expect(late).toHaveLength(7);
    for (const x of late) expect(x.outcome).toBe('applied:skipped');
    const switchedOff = await sql<{ id: string }>(
      `SELECT id::text FROM platform.outbox_events WHERE id = ANY($1::uuid[]) AND event_type = $2
          AND (payload_json->>'enabled')::boolean = false`,
      [pgArray(late.map((x) => x.eventId)), EV.PREFERENCE_CHANGED],
    );
    expect(switchedOff).toHaveLength(3);
    for (const off of switchedOff)
      expect(late.find((x) => x.eventId === off.id)?.outcome).toBe('applied:skipped');
    expect(await states('C1')).toMatchObject({
      H4a: 'SUPPRESSED CONSENT_NOT_GRANTED',
      H4b: 'SUPPRESSED CONSENT_NOT_GRANTED',
      H4c: 'SUPPRESSED PREFERENCE_OPTED_OUT',
    });
  }, 120_000);

  // =================================================================================================
  test('4. Engagement rechecks at delivery: H1 and H8 delivered; a suppression, a withdrawal, a preference off and a policy DENY refused with their exact code; nothing reaches their inbox; each recipient settles', async () => {
    scenario = '4 recheck at delivery';
    // after SEND_REQUESTED: H7 withdraws, H7p switches marketing off, H7d's policy answer is DENY
    await withdraw('H7');
    await preference('H7p', 'in_app', false);
    engagementPolicy.set(h('H7d').userId, 'DENY');
    note('Engagement policy fixture: H7d DENY', FIXTURE.frequency, 'fixture', 'switched');
    const sends = await pump(CONSUMER.campaignSend);
    expect(sends.map((x) => x.outcome)).toEqual(Array<string>(8).fill('applied:applied'));
    const sendKeys = ['H1', 'H5', 'H7', 'H7p', 'H7d', 'H8', 'H10', 'H11'];
    for (const key of sendKeys) expect((await noticeOf(key)).state, key).toBe('QUEUED');
    // H10 and H11 go through the in-app channel stand-in before the send job (D-3 f)
    await standIn((await noticeOf('H10')).id, 'FAILED_PERMANENT');
    await standIn((await noticeOf('H11')).id, 'UNKNOWN');
    // the job sends every QUEUED notice in the database: ours (six: H10 and H11 already went
    // through the stand-in) and any another suite left; theirs are counted, then read back
    const queued = await sql<{ id: string; ours: boolean }>(
      `SELECT id::text, recipient_user_id::text = ANY($1::text[]) AS ours
         FROM engagement.notifications WHERE state = 'QUEUED'`,
      [ourUsers()],
    );
    expect(queued.filter((n) => n.ours)).toHaveLength(6);
    const theirs = queued.filter((n) => !n.ours).map((n) => n.id);
    const summary = await runJob(
      engagement.sendNotificationJob,
      JOB.send,
      'the send job delivers C1',
    );
    const theirsDelivered = (
      await sql(
        'SELECT 1 FROM engagement.notifications WHERE id::text = ANY($1::text[]) AND state = $2',
        [pgArray(theirs), 'DELIVERED'],
      )
    ).length;
    // ours: H1 and H8 delivered, H5, H7, H7p and H7d refused (final, so counted as other)
    expect(summary).toMatchObject({
      scanned: 6 + theirs.length,
      delivered: 2 + theirsDelivered,
      failed: 0,
    });
    expect(Number(summary.withheld) + Number(summary.other)).toBe(
      4 + theirs.length - theirsDelivered,
    );
    expect(Number(summary.other)).toBeGreaterThanOrEqual(4);
    expect(
      await sql(
        'SELECT 1 FROM engagement.notifications WHERE recipient_user_id::text = ANY($1::text[]) AND stale_flagged_at IS NOT NULL',
        [ourUsers()],
      ),
    ).toEqual([]);
    const expected: Record<string, [string, string | null]> = {
      H1: ['DELIVERED', null],
      H8: ['DELIVERED', null],
      H5: ['FAILED_FINAL', 'SUPPRESSED'],
      H7: ['FAILED_FINAL', 'CONSENT_NOT_GRANTED'],
      H7p: ['FAILED_FINAL', 'PREFERENCE_NOT_ENABLED'],
      H7d: ['FAILED_FINAL', 'PROMOTIONAL_POLICY_DENIED'],
    };
    for (const [key, [state, eligibility]] of Object.entries(expected)) {
      const n = await noticeOf(key);
      expect([key, n.state], key).toEqual([key, state]);
      const refusal = await auditOf('engagement.notification.refused-promotional', n.id);
      if (eligibility === null) {
        expect(refusal, key).toEqual([]);
        continue;
      }
      expect(n.final_reason, key).toBe('NOT_ELIGIBLE');
      expect(
        refusal.map((x) => [
          x.actor_id,
          x.after_summary?.eligibility_reason,
          x.after_summary?.escalate,
        ]),
        key,
      ).toEqual([[SENDER.id, eligibility, false]]);
      const failed = await eventsAbout(EV.FAILED, n.id);
      expect(
        failed.map((e) => [
          e.event_version,
          e.payload_json.final,
          e.payload_json.escalate,
          e.payload_json.campaign_send_outcome,
        ]),
        key,
      ).toEqual([[2, true, false, 'REFUSED']]);
      expect(await eventsAbout(EV.DELIVERED, n.id), key).toEqual([]);
    }
    expect((await noticeOf('H10')).state).toBe('FAILED');
    expect((await noticeOf('H11')).state).toBe('SENT');
    // the settling events reach Growth: SENT for the delivered, FAILED ENGAGEMENT_REFUSED for the refused
    await pump(CONSUMER.delivered);
    await pump(CONSUMER.failed);
    expect(await states('C1')).toMatchObject({
      H1: 'SENT',
      H8: 'SENT',
      H5: 'FAILED ENGAGEMENT_REFUSED',
      H7: 'FAILED ENGAGEMENT_REFUSED',
      H7p: 'FAILED ENGAGEMENT_REFUSED',
      H7d: 'FAILED ENGAGEMENT_REFUSED',
      H10: 'SEND_REQUESTED',
      H11: 'SEND_REQUESTED',
    });
    for (const key of ['H5', 'H7', 'H7p', 'H7d']) {
      const r = await recipient('C1', key);
      expect(
        (await auditOf('growth.recipient.record_send_failure', r.id)).map((x) => [
          x.actor_id,
          x.after_summary?.reason_code,
        ]),
        key,
      ).toEqual([[systemActorId(CONSUMER.failed), 'ENGAGEMENT_REFUSED']]);
    }
    // no refused notice reaches an inbox; H1 reads the delivered one with the staff-written wording
    for (const key of ['H5', 'H7', 'H7p', 'H7d']) {
      const listed = await act(
        `${key} reads the inbox`,
        h(key),
        'listNotifications',
        'GET',
        '/notifications',
      );
      ok(listed);
      expect((listed.data.notifications as unknown[]).length, key).toBe(0);
    }
    const inbox = await act(
      'H1 reads the inbox',
      h('H1'),
      'listNotifications',
      'GET',
      '/notifications',
    );
    ok(inbox);
    const listed = inbox.data.notifications as { id: string; body: string }[];
    expect(listed.map((n) => [n.id, n.body])).toEqual([[(await noticeOf('H1')).id, WORDING]]);
    // that no refusal opens an Operations case is asserted in test 5, after the intake has run
    // H7's notice once more after the withdrawal (deviation, section 9): a FAILED_FINAL notice is
    // never retried; the retry job leaves it and a send on it is refused by the notice machine
    const h7 = await noticeOf('H7');
    await runJob(engagement.retryDeliveryJob, JOB.retry, 'the retry job after the withdrawal');
    await runJob(engagement.sendNotificationJob, JOB.send, 'the send job after the withdrawal');
    expect((await noticeOf('H7')).state).toBe('FAILED_FINAL');
    const again = await inTx((tx) =>
      engagementApp.commands.sendMessage(tx, {
        actor: SENDER,
        operationId: randomUUID(),
        notificationId: h7.id,
      }),
    ).catch((error: unknown) => error as { code?: string });
    expect((again as { code?: string }).code).toBe('ENGAGEMENT_INVALID_STATE_TRANSITION');
    note(
      'a send of H7 notice after the withdrawal',
      JOB.send,
      'sendMessage',
      String((again as { code?: string }).code),
    );
    expect(
      await sql(
        'SELECT count(*)::int AS n FROM engagement.delivery_attempts WHERE notification_id = $1',
        [h7.id],
      ),
    ).toEqual([{ n: 0 }]);
    expect(await eventsAbout(EV.DELIVERED, h7.id)).toEqual([]);
  }, 120_000);

  // =================================================================================================
  test('5. the escalated delivery failure (D-9 c) reaches a person: H10 FAILED_FINAL escalated, recipient FAILED, an Operations case S-D takes, notes and resolves; no service record changes', async () => {
    scenario = '5 escalated failure';
    const before = await fingerprint(WINDOW_SCHEMAS);
    const h10 = await noticeOf('H10');
    await runJob(engagement.retryDeliveryJob, JOB.retry, 'the retry job decides H10');
    expect((await noticeOf('H10')).state).toBe('FAILED_FINAL');
    const failed = await eventsAbout(EV.FAILED, h10.id);
    expect(
      failed.map((e) => [
        e.payload_json.final,
        e.payload_json.escalate,
        e.payload_json.campaign_send_outcome,
      ]),
    ).toEqual([
      [false, false, null],
      [true, true, 'FAILED'],
    ]);
    await pump(CONSUMER.failed);
    expect((await states('C1')).H10).toBe('FAILED ENGAGEMENT_FAILED');
    expect(
      (
        await auditOf('growth.recipient.record_send_failure', (await recipient('C1', 'H10')).id)
      ).map((x) => [x.actor_id, x.after_summary?.reason_code]),
    ).toEqual([[systemActorId(CONSUMER.failed), 'ENGAGEMENT_FAILED']]);
    const intake = await pump(CONSUMER.intake);
    expect(await fingerprint(WINDOW_SCHEMAS)).toEqual(before);
    // the intake saw every failure of ours so far; only H10's final, escalated one opens a case
    const escalated = failed.at(-1)?.id;
    expect(intake.map((x) => x.eventId)).toContain(escalated);
    expect(intake.find((x) => x.eventId === escalated)?.outcome).toBe('applied:applied');
    for (const x of intake.filter((y) => y.eventId !== escalated))
      expect(x.outcome, x.eventId).toBe('applied:skipped');
    expect(
      await sql<{ subject_id: string }>(
        "SELECT subject_id::text FROM operations.ops_cases WHERE subject_type = 'NOTIFICATION' AND subject_id::text = ANY($1::text[])",
        [pgArray(await ourNotices())],
      ),
    ).toEqual([{ subject_id: h10.id }]);
    const [opsCase] = await sql<{ id: string; version: number; state: string; case_kind: string }>(
      "SELECT id::text, version, state, case_kind FROM operations.ops_cases WHERE subject_type = 'NOTIFICATION' AND subject_id = $1",
      [h10.id],
    );
    expect(opsCase).toMatchObject({ case_kind: 'NOTIFICATION_FAILURE', state: 'OPEN' });
    const caseId = opsCase?.id ?? '';
    const M = '/manage/ops';
    ok(await act('S-D reads the case', sD, 'getOpsCase', 'GET', `${M}/cases/${caseId}`));
    let version = opsCase?.version ?? 0;
    const caseStep = async (
      step: string,
      operationId: string,
      suffix: string,
      body: Record<string, unknown> = {},
    ) => {
      const r = await act(step, sD, operationId, 'POST', `${M}/cases/${caseId}${suffix}`, {
        expected_version: version,
        ...body,
      });
      ok(r);
      version = (r.data.case as { version: number }).version;
      return (r.data.case as { state: string }).state;
    };
    expect(
      await caseStep('S-D takes the case', 'assignOpsCase', '/assignment', {
        assignee_user_id: sD.userId,
      }),
    ).toBe('ASSIGNED');
    await caseStep('S-D records what was done', 'addOpsCaseNote', '/notes', {
      body_text: 'Checked: a promotional reminder failed for a synthetic homeowner; no resend.',
    });
    expect(await caseStep('S-D resolves the case', 'resolveOpsCase', '/resolution')).toBe(
      'RESOLVED',
    );
    // the H11 answer was unknown: the notice stays SENT, nothing settles, the recipient stays
    // SEND_REQUESTED (a timeout is never recorded as delivered, D-8 e)
    const h11 = await noticeOf('H11');
    expect(h11.state).toBe('SENT');
    expect(await eventsAbout(EV.DELIVERED, h11.id)).toEqual([]);
    expect(await eventsAbout(EV.FAILED, h11.id)).toEqual([]);
    expect((await states('C1')).H11).toBe('SEND_REQUESTED');
  }, 120_000);

  // =================================================================================================
  test('6. exactly once (D-8): the send request and the settling event delivered again, with the marker and without it, change nothing; the send job again requests nothing', async () => {
    scenario = '6 exactly once';
    const h1 = await recipient('C1', 'H1');
    const [request] = await eventsAbout(EV.SEND_REQUESTED, h1.id);
    if (request === undefined) throw new Error('no send request');
    const notice = await noticeOf('H1');
    const [settled] = await eventsAbout(EV.DELIVERED, notice.id);
    if (settled === undefined) throw new Error('no settling event');
    expect(settled.payload_json).toMatchObject({
      campaign_recipient_id: h1.id,
      campaign_send_outcome: 'DELIVERED',
      message_class: 'PROMOTIONAL',
    });
    const engagementOf = async () =>
      JSON.stringify({
        sends: await sql(
          'SELECT id FROM engagement.promotional_sends WHERE campaign_recipient_id = $1',
          [h1.id],
        ),
        notices: await sql(
          'SELECT id, state, version FROM engagement.notifications WHERE related_record_id = $1',
          [h1.id],
        ),
        recorded: await sql(
          "SELECT count(*)::int AS n FROM platform.audit_events WHERE action = 'engagement.promotional.request-recorded' AND resource_id IN (SELECT id::text FROM engagement.promotional_sends WHERE campaign_recipient_id = $1)",
          [h1.id],
        ),
      });
    const growthOf = async () =>
      JSON.stringify({
        recipient: await recipient('C1', 'H1'),
        audit: await sql(
          "SELECT action, actor_id::text FROM platform.audit_events WHERE resource_id = $1 AND action LIKE 'growth.%' ORDER BY occurred_at, audit_id",
          [h1.id],
        ),
      });
    const engagementBefore = await engagementOf();
    const growthBefore = await growthOf();
    expect(JSON.parse(engagementBefore)).toMatchObject({
      sends: [expect.anything()],
      notices: [expect.objectContaining({ state: 'DELIVERED' })],
      recorded: [{ n: 1 }],
    });
    expect((await auditOf('growth.recipient.record_sent', h1.id)).map((x) => x.actor_id)).toEqual([
      systemActorId(CONSUMER.delivered),
    ]);
    // (b) the send request again: the marker present (duplicate), then the marker deleted
    expect(
      (await pump(CONSUMER.campaignSend, { ids: [request.id] })).map((x) => x.outcome),
    ).toEqual(['duplicate']);
    await dropMarker(CONSUMER.campaignSend, request.id);
    expect(
      (await pump(CONSUMER.campaignSend, { ids: [request.id] })).map((x) => x.outcome),
    ).toEqual(['applied:skipped']);
    expect(await engagementOf()).toBe(engagementBefore);
    // (c) the settling event again, both ways
    expect((await pump(CONSUMER.delivered, { ids: [settled.id] })).map((x) => x.outcome)).toEqual([
      'duplicate',
    ]);
    await dropMarker(CONSUMER.delivered, settled.id);
    expect((await pump(CONSUMER.delivered, { ids: [settled.id] })).map((x) => x.outcome)).toEqual([
      'applied:skipped',
    ]);
    expect(await growthOf()).toBe(growthBefore);
    // (d) the send job again: nothing more is requested
    await runJob(growth.processCampaignRecipientsJob, JOB.process, 'the send job again');
    expect((await sendRequestsOf('C1')).length).toBe(8);
    // H1's one notice, once in the inbox
    const inbox = await act(
      'H1 reads the inbox again',
      h('H1'),
      'listNotifications',
      'GET',
      '/notifications',
    );
    expect((inbox.data.notifications as { id: string }[]).map((n) => n.id)).toEqual([notice.id]);
    await complete('C1');
  }, 120_000);

  // =================================================================================================
  test('7. unsubscribe (D-10): a session-less link over H8 delivered notice suppresses MARKETING on every channel once; forged links are refused alike; C3 is refused at delivery before the forward job, C4 suppressed at evaluation after it', async () => {
    scenario = '7 unsubscribe';
    const notice = await noticeOf('H8');
    expect(notice.state).toBe('DELIVERED');
    const token = issueUnsubscribeToken(keyring, {
      notificationId: notice.id,
      issuedAt: new Date(),
      lifetimeSeconds: 3600,
    });
    note(
      'a link minted over H8 delivered in-app notice',
      FIXTURE.keyring,
      'issueUnsubscribeToken',
      'minted',
    );
    const anonymous: Who = { name: 'anonymous (H8 link)', principal: undefined };
    const written = async () =>
      JSON.stringify(
        await sql(
          `SELECT (SELECT count(*) FROM engagement.suppressions) AS s,
                  (SELECT count(*) FROM engagement.marketing_opt_out_requests) AS o,
                  (SELECT count(*) FROM platform.audit_events) AS a,
                  (SELECT count(*) FROM platform.outbox_events) AS e`,
        ),
      );
    const first = await act(
      'H8 posts the link without a session',
      anonymous,
      'unsubscribeFromMarketing',
      'POST',
      '/engagement/unsubscribe',
      { token },
    );
    ok(first);
    expect(first.data).toEqual({ unsubscribed: true });
    const suppressions = await sql<{ id: string; channel: string; scope: string }>(
      'SELECT id::text, channel, scope FROM engagement.suppressions WHERE user_id = $1 AND scope = $2 ORDER BY channel',
      [h('H8').userId, 'MARKETING'],
    );
    expect(suppressions.map((s) => [s.channel, s.scope])).toEqual([
      ['EMAIL', 'MARKETING'],
      ['IN_APP', 'MARKETING'],
    ]);
    for (const s of suppressions)
      expect((await eventsAbout(EV.SUPPRESSION_CREATED, s.id)).length).toBe(1);
    expect(
      await sql(
        'SELECT count(*)::int AS n FROM engagement.marketing_opt_out_requests WHERE user_id = $1',
        [h('H8').userId],
      ),
    ).toEqual([{ n: 1 }]);
    const applied = await sql<{ actor_id: string }>(
      "SELECT actor_id::text FROM platform.audit_events WHERE action = 'engagement.unsubscribe.applied' AND correlation_id = $1",
      [correlationOf(first)],
    );
    expect(applied.map((r) => r.actor_id)).toEqual([systemActorId('engagement.unsubscribe-link')]);
    const rows = await written();
    const again = await act(
      'H8 posts the same link again',
      anonymous,
      'unsubscribeFromMarketing',
      'POST',
      '/engagement/unsubscribe',
      { token },
    );
    ok(again);
    expect(again.data).toEqual({ unsubscribed: true });
    expect(await written()).toBe(rows);
    // one character altered; another homeowner's valid link re-pointed at H8's notice
    const altered = `${token.slice(0, -2)}${token.endsWith('AA') ? 'BB' : 'AA'}`;
    tokens.push(token, altered);
    const foreign = issueUnsubscribeToken(keyring, {
      notificationId: (await noticeOf('H1')).id,
      issuedAt: new Date(),
      lifetimeSeconds: 3600,
    });
    const parts = foreign.split('.');
    const payload = JSON.parse(Buffer.from(parts[2] ?? '', 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    const repointed = [
      parts[0],
      parts[1],
      Buffer.from(JSON.stringify({ ...payload, n: notice.id })).toString('base64url'),
      parts[3],
    ].join('.');
    tokens.push(foreign, repointed);
    const refusals = [
      await act(
        'a link altered by one character',
        anonymous,
        'unsubscribeFromMarketing',
        'POST',
        '/engagement/unsubscribe',
        { token: altered },
      ),
      await act(
        "another homeowner's link re-pointed at H8 notice",
        anonymous,
        'unsubscribeFromMarketing',
        'POST',
        '/engagement/unsubscribe',
        { token: repointed },
      ),
    ];
    for (const r of refusals) refused(r, 400, 'ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID');
    expect(new Set(refusals.map((r) => JSON.stringify(answerOf(r)))).size).toBe(1);
    expect(await written()).toBe(rows);
    expect(
      await sql('SELECT 1 FROM engagement.suppressions WHERE user_id = $1', [h('H1').userId]),
    ).toEqual([]);

    // C3, before the forward job: Growth reads no suppression list, so H8's send is requested
    // (G-VS-011-2, deviation L2) and Engagement refuses it SUPPRESSED; S-A starts the run S-B
    // approved (no second-person rule on start: recorded as a fact, D-12)
    await launch('C3', 'R3', ['H8'], ['IN_APP'], sA);
    await runJob(growth.evaluateCampaignAudienceJob, JOB.evaluate, 'the audience job evaluates C3');
    expect((await states('C3')).H8).toBe('ELIGIBLE');
    await runJob(growth.processCampaignRecipientsJob, JOB.process, 'the send job of C3');
    expect(await sendRequestsOf('C3')).toEqual(['H8']);
    await pump(CONSUMER.campaignSend);
    await runJob(engagement.sendNotificationJob, JOB.send, 'the send job delivers C3');
    const c3 = (await noticesOf(h('H8').userId)).filter((n) => n.id !== notice.id);
    expect(c3.map((n) => [n.state, n.final_reason])).toEqual([['FAILED_FINAL', 'NOT_ELIGIBLE']]);
    expect(
      (await auditOf('engagement.notification.refused-promotional', c3[0]?.id ?? '')).map(
        (x) => x.after_summary?.eligibility_reason,
      ),
    ).toEqual(['SUPPRESSED']);
    await pump(CONSUMER.failed);
    expect((await states('C3')).H8).toBe('FAILED ENGAGEMENT_REFUSED');
    await complete('C3');

    // the forward job: Customer & Identity records the opt-out and publishes the preference change
    await runJob(engagement.marketingOptOutForwardJob, JOB.optOut, 'the opt-out forward job');
    const changed = await sql<{ payload: Record<string, unknown> }>(
      `SELECT payload_json AS payload FROM platform.outbox_events
        WHERE event_type = $1 AND payload_json->>'user_id' = $2 AND payload_json->>'topic' = 'marketing'
          AND (payload_json->>'enabled')::boolean = false`,
      [EV.PREFERENCE_CHANGED, h('H8').userId],
    );
    expect(changed.length).toBeGreaterThanOrEqual(1);
    // H8 has no pending recipient now (C3's is FAILED, C4 starts after this): each of H8's
    // preference events (setup's switch-on and the opt-out's switch-offs) changes nothing
    const h8Preference = await pump(CONSUMER.preferenceChanged, { userId: h('H8').userId });
    expect(h8Preference).toHaveLength(1 + changed.length);
    for (const x of h8Preference) expect(x.outcome).toBe('applied:skipped');
    // C4: H8 is suppressed at evaluation, PREFERENCE_OPTED_OUT
    await launch('C4', 'R4', ['H8']);
    await runJob(growth.evaluateCampaignAudienceJob, JOB.evaluate, 'the audience job evaluates C4');
    expect((await states('C4')).H8).toBe('SUPPRESSED PREFERENCE_OPTED_OUT');
    expect(
      (await auditOf('growth.recipient.suppress_recipient', (await recipient('C4', 'H8')).id)).map(
        (x) => [x.actor_id, x.after_summary?.reason_code],
      ),
    ).toEqual([[systemActorId(JOB.evaluate), 'PREFERENCE_OPTED_OUT']]);
    await runJob(growth.processCampaignRecipientsJob, JOB.process, 'the send job of C4');
    expect(await sendRequestsOf('C4')).toEqual([]);
    await complete('C4');
  }, 180_000);

  // =================================================================================================
  test('8. authorization (D-12): an ops agent, a one-factor administrator, a homeowner and anonymous are refused on every campaign route with nothing written; H9 reads none of H1 notices', async () => {
    scenario = '8 authorization';
    const c1 = campaign('C1');
    const runId = runOf('C1');
    const recipientId = (await recipient('C1', 'H1')).id;
    const routes: readonly [string, 'GET' | 'POST', string, unknown][] = [
      [
        'createCampaign',
        'POST',
        '/campaigns',
        { campaign_type: CAMPAIGN_TYPE, display_name: 'x', reason: REASON },
      ],
      ['listCampaigns', 'GET', '/campaigns', undefined],
      ['getCampaign', 'GET', `/campaigns/${c1.id}`, undefined],
      [
        'createCampaignVersion',
        'POST',
        `/campaigns/${c1.id}/versions`,
        { audience_definition_id: c1.id, expected_version: c1.version, reason: REASON },
      ],
      [
        'validateCampaign',
        'POST',
        `/campaigns/${c1.id}/validation`,
        { campaign_version_id: c1.versions[0]?.id, expected_version: c1.version, reason: REASON },
      ],
      [
        'scheduleCampaign',
        'POST',
        `/campaigns/${c1.id}/schedule`,
        {
          campaign_version_id: c1.versions[0]?.id,
          scheduled_for: SCHEDULED_FOR,
          expected_version: c1.version,
          reason: REASON,
        },
      ],
      [
        'startCampaignRun',
        'POST',
        `/campaigns/${c1.id}/run`,
        { expected_version: c1.version, reason: REASON },
      ],
      [
        'pauseCampaign',
        'POST',
        `/campaigns/${c1.id}/pause`,
        { expected_version: c1.version, reason: REASON },
      ],
      [
        'completeCampaign',
        'POST',
        `/campaigns/${c1.id}/completion`,
        { expected_version: c1.version, reason: REASON },
      ],
      ['getCampaignRun', 'GET', `/campaign-runs/${runId}`, undefined],
      ['getCampaignRecipientStatus', 'GET', `/campaign-recipients/${recipientId}`, undefined],
      [
        'getCampaignAttributions',
        'GET',
        `/campaign-recipients/${recipientId}/attributions`,
        undefined,
      ],
      [
        'createSegment',
        'POST',
        '/segments',
        { audience_display_name: 'x', attribute: 'MARKETING_CONSENT', reason: REASON },
      ],
    ];
    const written = async () =>
      JSON.stringify(
        await sql(
          `SELECT (SELECT count(*) FROM growth.campaigns) + (SELECT count(*) FROM growth.segments)
                + (SELECT count(*) FROM growth.campaign_versions) + (SELECT count(*) FROM growth.campaign_runs)
                + (SELECT count(*) FROM growth.audience_definitions) AS growth,
                  (SELECT count(*) FROM platform.audit_events) AS audit,
                  (SELECT count(*) FROM platform.outbox_events) AS events`,
        ),
      );
    const before = await written();
    const homeownerWho = h('H2');
    for (const [operationId, method, path, body] of routes) {
      refused(
        await act(
          `anonymous on ${operationId}`,
          { name: 'anonymous', principal: undefined },
          operationId,
          method,
          `${G}${path}`,
          body,
        ),
        401,
        'AUTH_REQUIRED',
      );
      refused(
        await act(
          `S-D (ops_agent) on ${operationId}`,
          sD,
          operationId,
          method,
          `${G}${path}`,
          body,
        ),
        403,
        'AUTH_FORBIDDEN',
      );
      refused(
        await act(
          `H2 (homeowner) on ${operationId}`,
          homeownerWho,
          operationId,
          method,
          `${G}${path}`,
          body,
        ),
        403,
        'AUTH_FORBIDDEN',
      );
      refused(
        await act(
          `S-B with one factor on ${operationId}`,
          { ...sB, principal: sessionAs(sB.principal, 'one-factor') },
          operationId,
          method,
          `${G}${path}`,
          body,
        ),
        401,
        'AUTH_MULTI_FACTOR_REQUIRED',
      );
    }
    expect(await written()).toBe(before);
    // the staff read the recipient: H1 SENT
    const status = await act(
      'S-B reads H1 recipient',
      sB,
      'getCampaignRecipientStatus',
      'GET',
      `${G}/campaign-recipients/${recipientId}`,
    );
    ok(status);
    expect(status.data).toMatchObject({ id: recipientId, state: 'SENT' });
    // H9 reads none of H1's notices; a mark-read of H1's notice answers as an unknown id does
    const h1Notice = await noticeOf('H1');
    const inbox = await act(
      'H9 reads the inbox',
      h('H9'),
      'listNotifications',
      'GET',
      '/notifications',
    );
    ok(inbox);
    expect(inbox.data.notifications).toEqual([]);
    const h1NoticeRow = async () =>
      JSON.stringify(
        await sql(
          `SELECT (SELECT row(state, read_at, version)::text FROM engagement.notifications WHERE id = $1) AS notice,
                  (SELECT count(*) FROM platform.audit_events) AS audit,
                  (SELECT count(*) FROM platform.outbox_events) AS events`,
          [h1Notice.id],
        ),
      );
    const beforeRead = await h1NoticeRow();
    const foreign = await act(
      "H9 marks H1's promotional notice read",
      h('H9'),
      'markNotificationRead',
      'POST',
      `/notifications/${h1Notice.id}/read`,
      { expected_version: 1 },
    );
    const unknown = await act(
      'H9 marks an unknown notice read',
      h('H9'),
      'markNotificationRead',
      'POST',
      `/notifications/${randomUUID()}/read`,
      { expected_version: 1 },
    );
    expect(answerOf(foreign)).toMatchObject({ status: 403, error: { code: 'AUTH_FORBIDDEN' } });
    expect(answerOf(unknown)).toEqual(answerOf(foreign));
    expect(await h1NoticeRow()).toBe(beforeRead);
    refused(
      await act(
        'anonymous reads the inbox',
        { name: 'anonymous', principal: undefined },
        'listNotifications',
        'GET',
        '/notifications',
      ),
      401,
      'AUTH_REQUIRED',
    );
    // recorded as a fact, not a refusal: S-A started C3, which S-B approved (test 7)
    const started = await auditOf('growth.campaign.run_started', campaign('C3').id);
    const approvedRow = await auditOf('growth.campaign.approved', campaign('C3').id);
    expect([approvedRow.map((r) => r.actor_id), started.map((r) => r.actor_id)]).toEqual([
      [sB.userId],
      [sA.userId],
    ]);
  }, 180_000);

  // =================================================================================================
  test('9. forced failure (D-9 a): C2 requests one send, the candidate source answers a malformed page, the run pauses with its audit row and sends nothing more; no service record changes; a booking still works; S-B reads the cause and completes C2', async () => {
    scenario = '9 forced failure';
    await launch('C2', 'R2', ['G1', 'G2', 'G3']);
    const before = await fingerprint(WINDOW_SCHEMAS);
    // page size 1: a page that all moved leaves the next page to the next run (jobs.ts paging)
    for (const eligible of [1, 2, 3]) {
      await runJob(
        growthPaged.evaluateCampaignAudienceJob,
        JOB.evaluate,
        `the audience job evaluates one page of C2 (page size 1, run ${String(eligible)})`,
      );
      expect(Object.values(await states('C2')).filter((s) => s === 'ELIGIBLE')).toHaveLength(
        eligible,
      );
    }
    expect(Object.values(await states('C2'))).toEqual(['ELIGIBLE', 'ELIGIBLE', 'ELIGIBLE']);
    await runJob(
      growthPaged.processCampaignRecipientsJob,
      JOB.process,
      'the send job requests one send of C2',
    );
    expect((await sendRequestsOf('C2')).length).toBe(1);
    malformed.add(regionOf('R2'));
    note(
      'the candidate source answers a malformed page for R2',
      FIXTURE.candidates,
      'listCandidates',
      'malformed',
    );
    const failed = await runJob(
      growthPaged.evaluateCampaignAudienceJob,
      JOB.evaluate,
      'the audience job meets the malformed page',
    );
    // C2's own outcome below (the job also visits any other suite's running campaign)
    expect(failed.error_codes).toContain('STEP_CONTRACT_FAULT');
    const c2 = campaign('C2').id;
    expect(
      (await sql<{ state: string }>('SELECT state FROM growth.campaigns WHERE id = $1', [c2]))[0]
        ?.state,
    ).toBe('PAUSED');
    const paused = await auditOf('growth.campaign.run_failed', c2);
    expect(
      paused.map((r) => [
        r.actor_type,
        r.actor_id,
        r.reason,
        r.after_summary?.pause_cause,
        r.after_summary?.failure_code,
      ]),
    ).toEqual([
      [
        'system',
        systemActorId(JOB.evaluate),
        'STEP_CONTRACT_FAULT',
        'RUN_FAILED',
        'STEP_CONTRACT_FAULT',
      ],
    ]);
    await runJob(
      growthPaged.processCampaignRecipientsJob,
      JOB.process,
      'the send job after the pause',
    );
    await runJob(
      growth.processCampaignRecipientsJob,
      JOB.process,
      'the send job after the pause (default page)',
    );
    expect((await sendRequestsOf('C2')).length).toBe(1);
    const c2States = Object.values(await states('C2')).sort();
    expect(c2States).toEqual(['ELIGIBLE', 'ELIGIBLE', 'SEND_REQUESTED']);
    // the one requested send meets the Engagement policy placeholder (null): refused UNDECIDED
    await pump(CONSUMER.campaignSend);
    await runJob(engagement.sendNotificationJob, JOB.send, 'the send job delivers C2');
    const [requestedUser] = await sql<{ user_id: string }>(
      `SELECT payload_json->>'recipient_user_id' AS user_id FROM platform.outbox_events WHERE event_type = $1 AND payload_json->>'campaign_run_id' = $2`,
      [EV.SEND_REQUESTED, runOf('C2')],
    );
    const [g] = await noticesOf(requestedUser?.user_id ?? '');
    expect(
      (await auditOf('engagement.notification.refused-promotional', g?.id ?? '')).map(
        (x) => x.after_summary?.eligibility_reason,
      ),
    ).toEqual(['PROMOTIONAL_POLICY_UNDECIDED']);
    await pump(CONSUMER.failed);
    // no Operations case exists for the paused run: G-VS-011-3 (L3) is open, the interim is a person
    // reading the audit row (below); nor for its refused notice
    expect(
      await sql('SELECT 1 FROM operations.ops_cases WHERE subject_id::text = ANY($1::text[])', [
        pgArray([c2, runOf('C2'), g?.id ?? '']),
      ]),
    ).toEqual([]);
    // no service record changed during the leg; the detector tells a changed row apart
    expect(await fingerprint(WINDOW_SCHEMAS)).toEqual(before);
    await sql(
      "UPDATE home.service_regions SET display_name = display_name || ' (changed)' WHERE id = $1 RETURNING id",
      [regionOf('R2')],
    );
    expect(await fingerprint(WINDOW_SCHEMAS)).not.toEqual(before);
    await sql(
      "UPDATE home.service_regions SET display_name = replace(display_name, ' (changed)', '') WHERE id = $1 RETURNING id",
      [regionOf('R2')],
    );
    expect(await fingerprint(WINDOW_SCHEMAS)).toEqual(before);
    note(
      'detector control: one row changed and restored (test-only write)',
      'test fixture',
      'fingerprint',
      'told apart',
    );
    // service operations go on while C2 is paused: a homeowner books
    await serviceRequest('H1 books while C2 is paused');
    // the person of the interim (L3): S-B reads C2 paused and its cause, then completes it
    const read = await act('S-B reads C2', sB, 'getCampaign', 'GET', `${G}/campaigns/${c2}`);
    ok(read);
    expect(campaignOf(read).state).toBe('PAUSED');
    const listed = await act(
      'S-B lists C2 audit rows',
      sB,
      'listAuditEvents',
      'GET',
      `/manage/audit?resource_type=campaign&resource_id=${c2}&action=growth.campaign.run_failed`,
    );
    ok(listed);
    const rows = listed.data.audit_events as { audit_id: string; action: string }[];
    expect(rows.map((r) => r.action)).toEqual(['growth.campaign.run_failed']);
    const auditId = rows[0]?.audit_id ?? '';
    const revealed = await act(
      'S-B reveals the run failure',
      sB,
      'revealAuditEvent',
      'POST',
      `/manage/audit/${auditId}/reveal`,
      {
        reason: 'VS011 fixture: reading why C2 stopped',
      },
    );
    ok(revealed);
    expect(JSON.stringify(revealed.data)).toContain('STEP_CONTRACT_FAULT');
    await complete(
      'C2',
      sB,
      'VS011 fixture: the run failed on a malformed candidate page; completed by a person (OD-W9-24 A interim)',
    );
    expect((await auditOf('growth.campaign.completed', c2)).map((r) => r.actor_id)).toEqual([
      sB.userId,
    ]);
  }, 180_000);

  // =================================================================================================
  test('10. what followed the reminder (plan section 10; OD-W9-10 A): H1, SENT, books and later has a job completed; each is one fact, H8 of another home has none, no CAMPAIGN_CONVERTED, both stay SENT', async () => {
    scenario = '10 facts after the reminder';
    const h1 = await recipient('C1', 'H1');
    expect(h1.state).toBe('SENT');
    const requestId = await serviceRequest('H1 books after the campaign');
    const handed = await pump(CONSUMER.serviceRequested);
    const [booked] = await sql<{ id: string; at: Date }>(
      `SELECT id::text, occurred_at AS at FROM platform.outbox_events
        WHERE event_type = 'fixora.marketplace_fulfillment.service_requested'
          AND payload_json->>'service_request_id' = $1`,
      [requestId],
    );
    if (booked === undefined) throw new Error('no SERVICE_REQUESTED');
    expect(handed.at(-1)).toEqual({ eventId: booked.id, outcome: 'applied:applied' });
    // no technician journey runs in this suite: the completed job of that request is a hand-made
    // event, valid against its registered contract; its home is read from the real Fulfillment
    const completedAt = new Date(booked.at.getTime() + 60_000).toISOString();
    const workOrderId = randomUUID();
    const completed = assertValidEvent(contracts, {
      event_id: randomUUID(),
      event_type: 'fixora.service_execution.work_completed',
      event_version: 1,
      aggregate_type: 'WorkOrder',
      aggregate_id: workOrderId,
      occurred_at: completedAt,
      recorded_at: completedAt,
      actor_type: 'user',
      actor_id: h('H8').userId,
      market_id: null,
      correlation_id: randomUUID(),
      causation_id: null,
      payload: {
        work_order_id: workOrderId,
        service_request_id: requestId,
        assignment_id: randomUUID(),
        technician_id: randomUUID(),
        technician_completion_id: randomUUID(),
        policy_decision_id: null,
        evidence_ids: [],
        completed_at: completedAt,
      },
      metadata: {
        producer: 'service-execution',
        schema: 'fixora.service_execution.work_completed.v1',
      },
    });
    const consumer = consumers.find((c) => c.name === CONSUMER.workCompleted);
    if (consumer === undefined) throw new Error('no work-completed consumer');
    const deliver = () =>
      runWithContext(
        continueCorrelation(
          { correlation_id: completed.correlation_id },
          { causation_id: completed.event_id },
        ),
        () =>
          a().database.transaction((tx) =>
            consumeOnce(tx, { consumer: consumer.name, event: completed }, (claim) =>
              consumer.handle(claim, completed),
            ),
          ),
      );
    expect(await deliver()).toMatchObject({ outcome: 'applied', result: 'applied' });
    expect((await deliver()).outcome).toBe('duplicate');
    note(
      'hand one completed job (a hand-made event) to the consumer, twice',
      consumer.name,
      'consumeOnce',
      'applied:applied,duplicate',
    );

    const listed = await act(
      'S-B reads what followed H1 reminder',
      sB,
      'getCampaignAttributions',
      'GET',
      `${G}/campaign-recipients/${h1.id}/attributions`,
    );
    ok(listed);
    // H1 also booked while C2 was paused, after its reminder: every later request is a fact
    const facts = (
      listed.data as {
        attributions: { source_event_id: string; source_event_type: string }[];
      }
    ).attributions.map((f) => [f.source_event_type, f.source_event_id]);
    expect(facts).toEqual([
      ...handed
        .filter((x) => x.outcome === 'applied:applied')
        .map((x) => ['SERVICE_REQUESTED', x.eventId]),
      ['WORK_COMPLETED', completed.event_id],
    ]);
    const h8 = await recipient('C1', 'H8');
    expect(
      await sql('SELECT 1 FROM growth.attributions WHERE campaign_recipient_id = $1', [h8.id]),
    ).toEqual([]);
    // facts, never a claim
    expect(
      await sql(`SELECT 1 FROM platform.outbox_events WHERE event_type = $3 AND ${OURS}`, [
        ourUsers(),
        ourCampaigns(),
        EV.CONVERTED,
      ]),
    ).toEqual([]);
    expect((await recipient('C1', 'H1')).state).toBe('SENT');
    expect((await recipient('C1', 'H8')).state).toBe('SENT');
  }, 180_000);

  // =================================================================================================
  test('11. C6: an email notice is refused QUIET_HOURS_UNCONFIGURED (no email reaches a sender) while the in-app one is delivered', async () => {
    scenario = '11 email fact';
    // the C6 audience reads both channels; the EMAIL template exists only from here (D-5)
    await pump(CONSUMER.engagementPreference, { userId: h('H13').userId });
    ok(
      await act(
        'S-A writes the email promotional template',
        sA,
        'createMessageTemplateVersion',
        'POST',
        '/manage/message-template-versions',
        {
          template_key: TEMPLATE_KEY,
          channel: 'EMAIL',
          subject: 'A seasonal reminder',
          body: WORDING,
        },
      ),
      201,
    );
    await launch('C6', 'R6', ['H13'], ['IN_APP', 'EMAIL']);
    await runJob(growth.evaluateCampaignAudienceJob, JOB.evaluate, 'the audience job evaluates C6');
    await runJob(growth.processCampaignRecipientsJob, JOB.process, 'the send job of C6');
    expect(await sendRequestsOf('C6')).toEqual(['H13']);
    await pump(CONSUMER.campaignSend);
    await runJob(engagement.sendNotificationJob, JOB.send, 'the send job delivers C6');
    const email = await noticeOf('H13', 'EMAIL');
    expect([email.state, email.final_reason]).toEqual(['FAILED_FINAL', 'NOT_ELIGIBLE']);
    expect(
      (await auditOf('engagement.notification.refused-promotional', email.id)).map(
        (x) => x.after_summary?.eligibility_reason,
      ),
    ).toEqual(['QUIET_HOURS_UNCONFIGURED']);
    expect((await noticeOf('H13', 'IN_APP')).state).toBe('DELIVERED');
    expect(
      await sql('SELECT 1 FROM engagement.delivery_attempts WHERE notification_id = $1', [
        email.id,
      ]),
    ).toEqual([]);
    await pump(CONSUMER.delivered);
    expect((await states('C6')).H13).toBe('SENT');
    await complete('C6');
  }, 120_000);

  // =================================================================================================
  test('12. the real fixora-worker, last (D-9 b): its audience job pauses C5 AUDIENCE_SOURCE_UNAVAILABLE, its Engagement refuses the notice PROMOTIONAL_DELIVERY_OFF and its Growth consumer fails the recipient; no service record changes', async () => {
    scenario = '12 real worker';
    // C5 started; its one send requested in this process and left unconsumed
    await launch('C5', 'R5', ['H12']);
    await runJob(growth.evaluateCampaignAudienceJob, JOB.evaluate, 'the audience job evaluates C5');
    await runJob(growth.processCampaignRecipientsJob, JOB.process, 'the send job of C5');
    const [request] = await eventsAbout(EV.SEND_REQUESTED, (await recipient('C5', 'H12')).id);
    if (request === undefined) throw new Error('no C5 send request');
    // every other campaign of ours is finished; every notice of ours is final but H11's (UNKNOWN,
    // by design). Only this suite's rows: other suites' campaigns and notices share the database
    const others = [...campaigns.entries()].filter(([key]) => key !== 'C5');
    expect(others.map(([key]) => key).sort()).toEqual(['C1', 'C2', 'C3', 'C4', 'C6']);
    const otherStates = await sql<{ state: string }>(
      'SELECT state FROM growth.campaigns WHERE id::text = ANY($1::text[])',
      [pgArray(others.map(([, c]) => c.id))],
    );
    expect(otherStates).toHaveLength(others.length);
    for (const c of otherStates) expect(['COMPLETED', 'PAUSED']).toContain(c.state);
    expect(
      await sql<{ id: string }>(
        "SELECT id::text FROM engagement.notifications WHERE recipient_user_id::text = ANY($1::text[]) AND state NOT IN ('DELIVERED', 'FAILED_FINAL')",
        [ourUsers()],
      ),
    ).toEqual([{ id: (await noticeOf('H11')).id }]);
    // nothing of ours that a consumer driven here reads is left pending before the mark hides it
    // (review item 17): every such row of ours, C5's request aside, is a duplicate or changes nothing
    for (const name of [
      CONSUMER.consentWithdrawn,
      CONSUMER.preferenceChanged,
      CONSUMER.campaignSend,
      CONSUMER.delivered,
      CONSUMER.failed,
      CONSUMER.serviceRequested,
      CONSUMER.intake,
    ]) {
      const left = await pump(name, { except: [request.id] });
      for (const x of left)
        expect(['duplicate', 'applied:skipped'], `${name} ${x.eventId}`).toContain(x.outcome);
    }
    // the real dispatcher carries only C5's row (plan D-13: a named test-only write). Marked
    // redispatch-settled too: the real worker's `event-redispatch` sweep re-sends every published row
    // no consumer marker settles, which would hand the whole database's history to the real
    // consumers (plan section 9, deviation V-5)
    await sql(
      'UPDATE platform.outbox_events SET published_at = coalesce(published_at, now()), redispatch_settled_at = coalesce(redispatch_settled_at, now()) WHERE id <> $1 RETURNING 1',
      [request.id],
    );
    note(
      'every earlier outbox row marked published and redispatch-settled (test-only write)',
      'test fixture',
      'outbox',
      'marked',
    );
    // the real worker's analytics projection (Intelligence, not AI: it projects each event it is
    // handed) writes these two; they are checked below to hold only this leg's events (item 15)
    const PROJECTION = ['intelligence.analytics_facts', 'intelligence.event_projections'];
    const before = await fingerprint(WINDOW_SCHEMAS, PROJECTION);
    const [legStart] = await sql<{ at: Date }>('SELECT now() AS at');
    await queueKeys();
    try {
      const from = w().lines.length;
      await w().start();
      const finished = (job: string, after: number) =>
        w().waitFor(
          (l) =>
            w().lines.indexOf(l) >= after &&
            l.message === 'scheduled job finished' &&
            l.job === job,
          `a run of ${job}`,
          60_000,
        );
      await finished(WORKER_JOB.evaluate, from);
      note(
        'fixora-worker started; the audience job ran',
        'fixora-worker',
        WORKER_JOB.evaluate,
        'ran',
      );
      await until(
        'C5 paused',
        async () =>
          (
            await sql<{ state: string }>('SELECT state FROM growth.campaigns WHERE id = $1', [
              campaign('C5').id,
            ])
          )[0]?.state === 'PAUSED',
      );
      expect(
        (await auditOf('growth.campaign.run_failed', campaign('C5').id)).map((r) => [
          r.actor_id,
          r.after_summary?.failure_code,
        ]),
      ).toEqual([[systemActorId(JOB.evaluate), 'AUDIENCE_SOURCE_UNAVAILABLE']]);
      // the dispatcher hands the send request to the real Engagement consumer; a restart asks for a send run
      await until('the C5 notices', async () => (await noticesOf(h('H12').userId)).length === 2);
      await w().stop();
      const next = w().lines.length;
      await w().start();
      await finished(WORKER_JOB.send, next);
      note('fixora-worker restarted; the send job ran', 'fixora-worker', WORKER_JOB.send, 'ran');
      await until('both C5 notices final', async () =>
        (await noticesOf(h('H12').userId)).every((n) => n.state === 'FAILED_FINAL'),
      );
      for (const n of await noticesOf(h('H12').userId)) {
        expect(
          (await auditOf('engagement.notification.refused-promotional', n.id)).map(
            (x) => x.after_summary?.eligibility_reason,
          ),
          n.channel,
        ).toEqual(['PROMOTIONAL_DELIVERY_OFF']);
      }
      await until(
        'H12 recipient failed',
        async () => (await recipient('C5', 'H12')).state === 'FAILED',
      );
      expect((await recipient('C5', 'H12')).reason_code).toBe('ENGAGEMENT_REFUSED');
    } finally {
      // stopped on a failure too, so no worker outlives the test (review item 15)
      await w().stop();
      note('fixora-worker stopped', 'fixora-worker', 'stop', 'stopped');
    }
    expect(await fingerprint(WINDOW_SCHEMAS, PROJECTION)).toEqual(before);
    // what the projection wrote: its rebuild job replays the projected events from the outbox (the
    // Diagnosis and Fulfillment events of this suite's service-request legs); no Growth or
    // Engagement event is a projected type, so no campaign or notice reaches it
    const projected = await sql<{ event_type: string | null }>(
      `SELECT DISTINCT e.event_type FROM intelligence.analytics_facts f
         LEFT JOIN platform.outbox_events e ON e.id = f.source_event_id
        WHERE f.created_at >= $1 ORDER BY 1`,
      [legStart?.at],
    );
    for (const p of projected)
      expect(p.event_type ?? 'no source event').toMatch(
        /^fixora\.(diagnosis_ai|marketplace_fulfillment)\./,
      );
    // of the rows recorded before the leg, the real worker's consumers handled C5's request only
    const handled = await sql<{ key: string }>(
      `SELECT DISTINCT idempotency_key AS key FROM platform.idempotency_records
        WHERE operation LIKE 'event-consumer:%' AND created_at >= $1
          AND idempotency_key IN (SELECT id::text FROM platform.outbox_events WHERE recorded_at < $1)`,
      [legStart?.at],
    );
    expect(handled).toEqual([{ key: request.id }]);
    await complete('C5');
    // H11 stays SENT with its UNKNOWN answer (D-8 e). It cannot be settled afterwards: an attempt's
    // outcome is written once (`recordDeliveryOutcome` answers a conflict for a second answer) and no
    // command closes a SENT notice whose attempt is answered. Once stale, another suite's send job in
    // this database flags it and records it once for a person (FIX-ENG-003); it is never delivered
    // or resent (review item 16, not applied as worded; plan section 9.1)
    expect((await noticeOf('H11')).state).toBe('SENT');
  }, 240_000);

  // =================================================================================================
  test('12b. the real fixora-worker with delivery `test` and no fixture composition (what a wrong variable could start outside production): the full recheck runs and refuses PROMOTIONAL_POLICY_UNDECIDED; nobody is found, nothing is delivered', async () => {
    scenario = '12b real worker, test mode';
    const tm = testModeWorker;
    if (tm === undefined) throw new Error('the suite did not start');
    // H12 again: consent granted, preference on, nothing suppressed. Only the missing frequency
    // policy (OD-W9-05) stands between the request and the person
    const earlier = new Set((await noticesOf(h('H12').userId)).map((n) => n.id));
    const added = async () => (await noticesOf(h('H12').userId)).filter((n) => !earlier.has(n.id));
    await launch('C7', 'R5', ['H12']);
    await runJob(growth.evaluateCampaignAudienceJob, JOB.evaluate, 'the audience job evaluates C7');
    await runJob(growth.processCampaignRecipientsJob, JOB.process, 'the send job of C7');
    const [request] = await eventsAbout(EV.SEND_REQUESTED, (await recipient('C7', 'H12')).id);
    if (request === undefined) throw new Error('no C7 send request');
    // as in test 12: the dispatcher carries C7's row only (test-only write)
    await sql(
      'UPDATE platform.outbox_events SET published_at = coalesce(published_at, now()), redispatch_settled_at = coalesce(redispatch_settled_at, now()) WHERE id <> $1 RETURNING 1',
      [request.id],
    );
    await queueKeys();
    try {
      await tm.start();
      expect(
        await tm.waitFor(
          (l) => l.message === 'fixora-worker started: outbox dispatcher running',
          'the start line',
        ),
      ).toMatchObject({ promotional_delivery: 'TEST', fixture_composition: false });
      note('fixora-worker started in test mode', 'fixora-worker', 'start', 'started');
      // it finds nobody by itself: no audience source is composed
      await until(
        'C7 paused',
        async () =>
          (
            await sql<{ state: string }>('SELECT state FROM growth.campaigns WHERE id = $1', [
              campaign('C7').id,
            ])
          )[0]?.state === 'PAUSED',
      );
      expect(
        (await auditOf('growth.campaign.run_failed', campaign('C7').id)).map(
          (r) => r.after_summary?.failure_code,
        ),
      ).toEqual(['AUDIENCE_SOURCE_UNAVAILABLE']);
      await until('the C7 notices', async () => (await added()).length === 2);
      await tm.stop();
      await tm.start(); // a restart asks for a send run
      await until('both C7 notices final', async () =>
        (await added()).every((n) => n.state === 'FAILED_FINAL' || n.state === 'DELIVERED'),
      );
      note('fixora-worker restarted; the send job ran', 'fixora-worker', WORKER_JOB.send, 'ran');
      const reasons: Record<string, unknown> = {};
      for (const n of await added()) {
        expect([n.channel, n.state, n.final_reason]).toEqual([
          n.channel,
          'FAILED_FINAL',
          'NOT_ELIGIBLE',
        ]);
        reasons[n.channel] = (
          await auditOf('engagement.notification.refused-promotional', n.id)
        ).map((x) => x.after_summary?.eligibility_reason);
        expect(
          await sql('SELECT 1 FROM engagement.delivery_attempts WHERE notification_id = $1', [
            n.id,
          ]),
        ).toEqual([]);
      }
      // the email preference of H12 was never set: its notice is refused one step earlier
      expect(reasons).toEqual({
        IN_APP: ['PROMOTIONAL_POLICY_UNDECIDED'],
        EMAIL: ['PREFERENCE_NOT_ENABLED'],
      });
      await until(
        'the C7 recipient failed',
        async () => (await recipient('C7', 'H12')).state === 'FAILED',
      );
    } finally {
      await tm.stop();
      note('fixora-worker stopped', 'fixora-worker', 'stop', 'stopped');
    }
    await complete('C7');
  }, 240_000);

  // =================================================================================================
  test('13. evidence (D-14): every route step has its request log line; each hop leads to exactly its events by its actor; refusals left no event; no token, address or wording in any log or the record', async () => {
    scenario = '13 evidence';
    const lines = requestLines(a().sink);
    const calls = evidence.filter((e) => e.status !== null);
    expect(calls.length).toBeGreaterThan(100);
    for (const e of calls) {
      expect(e.correlation_id, `step ${String(e.n)} ${e.step}`).toMatch(/^[0-9a-f-]{36}$/);
      expect(
        lines.some(
          (l) =>
            l.correlation_id === e.correlation_id &&
            l.operation_id === e.operation &&
            l.status === e.status &&
            l.actor_id === (e.status === 401 ? undefined : (e.actor_user_id ?? undefined)),
        ),
        `the request log line of step ${String(e.n)} ${e.step}`,
      ).toBe(true);
    }
    // FIX-VS-005 8a: each successful hop's correlation leads to exactly its events, by its actor
    const hops = calls.filter((e) => (e.status ?? 500) < 300 && e.correlation_id !== null);
    const seen = new Set<string>();
    for (const hop of hops) {
      const events = await sql<{ event_type: string; actor_type: string; actor_id: string | null }>(
        "SELECT event_type, actor_type, actor_id::text FROM platform.outbox_events WHERE correlation_id = $1 AND actor_type <> 'system' ORDER BY recorded_at, id",
        [hop.correlation_id],
      );
      for (const e of events) {
        expect([hop.step, e.actor_type, e.actor_id]).toEqual([hop.step, 'user', hop.actor_user_id]);
      }
      // a withdrawal also switches off each marketing preference that was on: every person here
      // who withdraws (H4a, H4b, H7) had it on in-app only, so exactly one PREFERENCE_CHANGED
      const expected =
        hop.operation === 'withdrawConsent'
          ? [EV.CONSENT_WITHDRAWN, EV.PREFERENCE_CHANGED]
          : (EVENTS_OF_OPERATION[hop.operation] ?? []);
      // events of one transaction share recorded_at: compared as a multiset, not by uuid order
      expect([hop.step, events.map((e) => e.event_type).sort()]).toEqual([
        hop.step,
        [...expected].sort(),
      ]);
      for (const type of expected) seen.add(type);
    }
    expect(seen.has(EV.CONSENT_WITHDRAWN)).toBe(true);
    // every successful staff write left at least one audit row under its call and its actor (D-14)
    const staffIds = new Set([sA, sB, sC, sD].map((p) => p.userId));
    const staffWrites = hops.filter(
      (e) => e.actor_user_id !== null && staffIds.has(e.actor_user_id) && e.method !== 'GET',
    );
    expect(staffWrites.length).toBeGreaterThan(30);
    for (const e of staffWrites) {
      const audited = await sql(
        'SELECT 1 FROM platform.audit_events WHERE correlation_id = $1 AND actor_id::text = $2',
        [e.correlation_id, e.actor_user_id],
      );
      expect(audited.length, `the audit row of step ${String(e.n)} ${e.step}`).toBeGreaterThan(0);
    }
    // a refused call leaves no event
    const refusedIds = calls
      .filter((e) => (e.status ?? 0) >= 400)
      .map((e) => e.correlation_id ?? '');
    expect(refusedIds.length).toBeGreaterThan(40);
    expect(
      await sql(
        'SELECT event_type FROM platform.outbox_events WHERE correlation_id = ANY($1::uuid[])',
        [`{${refusedIds.join(',')}}`],
      ),
    ).toEqual([]);
    // nothing carries money (OD-W9-08 A): no amount or currency in a campaign or a notice payload
    const payloads = await sql<{ payload: Record<string, unknown> }>(
      `SELECT payload_json AS payload FROM platform.outbox_events
        WHERE (event_type LIKE 'fixora.growth.%' OR event_type LIKE 'fixora.engagement.notification_%')
          AND ${OURS}`,
      [ourUsers(), ourCampaigns()],
    );
    expect(payloads.length).toBeGreaterThan(20);
    for (const p of payloads) expect(JSON.stringify(p.payload)).not.toMatch(/amount|currency/);
    // the run record statement and the leak scan
    const record = JSON.stringify(evidence);
    const logs =
      JSON.stringify(a().sink.records) +
      JSON.stringify(workerSink.records) +
      w().text() +
      (testModeWorker?.text() ?? '');
    for (const text of [record, logs]) {
      expect(text).not.toContain(ADDRESS.line1);
      expect(text).not.toContain('Fixture Heron Lane');
      for (const p of [sA, sB, sC, sD, ...H.values()])
        expect(text).not.toContain(p.principal.token);
    }
    // no unsubscribe token, minted or forged, in the API or worker logs or the record (item 12)
    expect(tokens).toHaveLength(4);
    for (const text of [record, logs]) for (const t of tokens) expect(text).not.toContain(t);
    // the staff-written wording in no log: API, worker sink and worker output
    expect(JSON.stringify(a().sink.records)).not.toContain(WORDING);
    expect(w().text()).not.toContain(WORDING);
    expect(JSON.stringify(workerSink.records)).not.toContain(WORDING);
    // the plan's section 9 "Measures" (W9-C11), not evidenced here, word for word in substance
    const statement = {
      identities: 'every identity synthetic; no real person reached',
      open: ['OD-W9-03', 'OD-W9-22'],
      fixtures: Object.values(FIXTURE),
      fixture_dependent: [
        'frequency decisions at Growth and Engagement (G-VS-011-4, vs011.fixture-frequency)',
        'the consent-read freshness bound (G-VS-011-5, vs011.fixture-consent-freshness)',
        'the audience candidates (G-VS-011-6, vs011.fixture-audience-candidates)',
      ],
      reused_test_values: [
        'fulfillment.scheduling and fulfillment.booking-blocks versions with the FIX-VS-004 suite values (test values, not decisions)',
      ],
      not_evidenced: [
        'a real completed job after a reminder (test 10 hands a hand-made WORK_COMPLETED event)',
        'that a reminder caused anything (OD-W9-10 A claims nothing) and every Phase J measure (FD-12, OD-ENG-001-01)',
        'lifecycle state (G-GROW-004-3)',
        'the unsubscribe link in an email (G-VS-011-8)',
        'any email delivery (OD-W7-10, OD-W7-15)',
        'delivery from the deployed worker (G-VS-011-7)',
        'suppression before the send request (deviation L2)',
      ],
    };
    const table = evidence.map(
      (e) =>
        `${String(e.n).padStart(3)} | ${e.scenario} | ${e.step} | ${e.actor} | ${e.operation} | ${String(e.status ?? '-')}${e.code === null ? '' : ` ${e.code}`} | ${e.outcome} | ${e.at} | ${e.correlation_id ?? '-'}`,
    );
    process.stdout.write(
      `FIX-VS-011 part 1 evidence (${String(evidence.length)} steps)\n${JSON.stringify(statement)}\n${table.join('\n')}\n`,
    );
    expect(new Set(evidence.map((e) => e.n)).size).toBe(evidence.length);
    const file = process.env.VS011_EVIDENCE_FILE;
    if (file !== undefined && file !== '')
      appendFileSync(file, `${JSON.stringify({ statement, evidence })}\n`);
  });
});
