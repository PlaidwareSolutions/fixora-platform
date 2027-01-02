/**
 * The retention registry of FIX-DATA-007 (decision D2): one source-controlled list of the data
 * classes whose rows expire, in the order the expiry job runs them. A class is `active` only when a
 * founder decision sets its window, cited with its statement and words; otherwise it is `deferred`,
 * with the reason and the decision or requirement that blocks it. The registry is data: it names
 * each active class's expiry operation by its export name in the owning package and imports none,
 * so this package never depends on an owner (a deployable binds the names to the operations).
 *
 * Changing a window needs a founder decision and a reviewed change to this file; no window lives
 * anywhere else, and none comes from configuration.
 */

/** Data Architecture Specification section 9. */
export const DATA_CLASSIFICATIONS = Object.freeze([
  'PUBLIC',
  'INTERNAL',
  'CONFIDENTIAL',
  'RESTRICTED',
] as const);

export type DataClassification = (typeof DATA_CLASSIFICATIONS)[number];

/**
 * A retention window: a whole number of days or of years, a closed set (decision D3). It is read in
 * UTC on the database clock: days are exact multiples of 24 hours; a year is the calendar year.
 */
export type RetentionWindow = { readonly days: number } | { readonly years: number };

interface RetentionClassBase {
  /**
   * Lower-case kebab-case: also the audit resource type, the metric label `data_class` and the
   * `job_id` of the job's failure record.
   */
  readonly id: string;
  /** The package or domain that owns the table and the expiry operation. */
  readonly owner: string;
  /** The table the class lives in, for documentation. */
  readonly table: string;
  readonly classification: DataClassification;
  /** What the class holds, in one sentence. */
  readonly description: string;
}

export interface ActiveRetentionClass extends RetentionClassBase {
  readonly status: 'active';
  readonly window: RetentionWindow;
  /** The decision that sets the window, for example `FD-14 statement 8`. */
  readonly source: string;
  /** The words of that decision which set this window, quoted exactly. */
  readonly sourceText: string;
  /** The export name of the expiry operation in the owning package. */
  readonly operation: string;
}

export interface DeferredRetentionClass extends RetentionClassBase {
  readonly status: 'deferred';
  /** Why the class cannot be active yet. */
  readonly reason: string;
  /** The decision or requirement that activates it, by a reviewed registry change. */
  readonly blockedBy: string;
}

export type RetentionClass = ActiveRetentionClass | DeferredRetentionClass;

export type RetentionRegistry = readonly RetentionClass[];

const FD14_STATEMENT_8 = 'FD-14 statement 8';
/** `docs/01-business/founder-decisions/founder-round-15.md`, the export file retention decision. */
const FOUNDER_ROUND_15_OD_ID_006_02 = 'Founder round 15, OD-ID-006-02';

/** `docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-operation-keys-30-days.md`. */
const OWNER_2026_12_24_PAYMENT_KEYS = 'Owner decision 2026-12-24, payment operation keys';

const SERVICE_OWNER = '@fixora/domain-service-execution';
const SERVICE_RECORD_REASON =
  'Founder round 17 (OD-W5-11 option A) keeps work-order records under a deferred retention class until the founder and counsel name a period (FD-14 follow-up F-4); nothing is purged by a job and the schema refuses DELETE. Activated, with a window and an ADR-0017 deletion path, by one reviewed registry change.';
const SERVICE_RECORD_BLOCKER = 'OD-W5-11 period (founder with counsel; FD-14 follow-up F-4)';

/** One Service Execution work-order table under the OD-W5-11 deferral (FIX-SVC-001 decision D-14). */
const serviceRecord = (
  id: string,
  table: string,
  classification: DataClassification,
  description: string,
): DeferredRetentionClass =>
  Object.freeze({
    id,
    owner: SERVICE_OWNER,
    table,
    classification,
    description,
    status: 'deferred',
    reason: SERVICE_RECORD_REASON,
    blockedBy: SERVICE_RECORD_BLOCKER,
  });

const COMMERCE_OWNER = '@fixora/domain-commerce';
const COMMERCE_RECORD_REASON =
  'Founder round 18 sent the retention of payment, refund, payout, dispute and reconciliation records to counsel and a CPA (OD-W6-14; FD-14 follow-up F-3); until they name periods every commerce record is kept, nothing is purged by a job and the schema refuses DELETE. Activated, with a window and an ADR-0017 deletion path, by one reviewed registry change.';
const COMMERCE_RECORD_BLOCKER = 'OD-W6-14 periods (counsel with a CPA; FD-14 follow-up F-3)';

/** One Commerce financial-record table under the OD-W6-14 deferral (FIX-COM-001 decision D-14). */
const commerceRecord = (
  id: string,
  table: string,
  classification: DataClassification,
  description: string,
): DeferredRetentionClass =>
  Object.freeze({
    id,
    owner: COMMERCE_OWNER,
    table,
    classification,
    description,
    status: 'deferred',
    reason: COMMERCE_RECORD_REASON,
    blockedBy: COMMERCE_RECORD_BLOCKER,
  });

const SUPPLY_OWNER = '@fixora/domain-marketplace-supply';
/** OD-W3-09 covers the licence, insurance and background-check documents and their records only. */
const SUPPLY_DOCUMENT_BLOCKER =
  'OD-W3-09 periods (founder with counsel; counsel annex A-4; FD-14 follow-up F-4)';
/** Every other Supply record waits for OD-SUP-RET-01 (Wave 3 register, raised 2026-11-29). */
const SUPPLY_RECORD_BLOCKER =
  'OD-SUP-RET-01 (founder with counsel; FD-14 follow-up F-4; answered together with OD-W3-09, which covers the documents and also names deletion rules for technicians)';

/** The placeholder of OD-W3-09 and OD-SUP-RET-01, as the Wave 3 register states it, closing every Supply reason. */
const SUPPLY_PLACEHOLDER =
  'Until then (OD-W3-09 and OD-SUP-RET-01 placeholder: keep everything until decided) records are retained under this deferred class and never purged by a retention job, and an account erasure erases nothing in this table (G-SUP-DEL-1). Activated, with a window and an ADR-0017 deletion path, by one reviewed registry change.';

/**
 * One Marketplace Supply table under the OD-W3-09 or OD-SUP-RET-01 deferral (G-SUP-DEL-1, found
 * 2026-11-29: the tables shipped since Wave 3 without a class). Each class states its own reason,
 * including exactly what the schema and the domain's commands do to its rows today.
 */
const supplyRecord = (
  id: string,
  table: string,
  classification: DataClassification,
  description: string,
  reason: string,
  blockedBy: typeof SUPPLY_DOCUMENT_BLOCKER | typeof SUPPLY_RECORD_BLOCKER,
): DeferredRetentionClass =>
  Object.freeze({
    id,
    owner: SUPPLY_OWNER,
    table,
    classification,
    description,
    status: 'deferred',
    reason: `${reason} ${SUPPLY_PLACEHOLDER}`,
    blockedBy,
  });

/**
 * The registered classes, in run order: the FD-14 statement 8 windows that are decided (consumer
 * markers since FIX-ID-004 stated the redelivery horizon), then the webhook receipt markers, whose
 * 30 days FD-14 makes conditional on a provider's redelivery horizon nothing bounds yet. Frozen to the leaves.
 */
const ENGAGEMENT_OWNER = '@fixora/domain-engagement';
const ENGAGEMENT_RECORD_BLOCKER =
  'OD-W7-14 period (founder with counsel; FD-14 follow-up F-4; lead-adopted 2026-11-23, counsel open)';

/**
 * One Engagement table under the OD-W7-14 deferral (FIX-ENG-001 decision D-13). Each class states
 * its own reason: what the table holds and why no period exists for it yet.
 */
const engagementRecord = (
  id: string,
  table: string,
  classification: DataClassification,
  description: string,
  reason: string,
): DeferredRetentionClass =>
  Object.freeze({
    id,
    owner: ENGAGEMENT_OWNER,
    table,
    classification,
    description,
    status: 'deferred',
    reason,
    blockedBy: ENGAGEMENT_RECORD_BLOCKER,
  });

/** The OD-W7-14 placeholder, as the Wave 7 register states it, closing every engagement reason. */
const OD_W7_14_PLACEHOLDER =
  'Until then (OD-W7-14 placeholder) records are retained under this deferred class, never purged automatically, nothing is deleted by a retention job, and the schema refuses DELETE outside the ADR-0017 account-erasure path (FIX-ENG-004 D-12). Activated, with a window, by one reviewed registry change.';

const OPERATIONS_OWNER = '@fixora/domain-operations';
const OPERATIONS_RECORD_BLOCKER = 'OD-W8-12 period (founder with counsel; FD-14 follow-up F-4)';

/** The OD-W8-12 placeholder, as the Wave 8 register states it, closing every operations reason. */
const OD_W8_12_PLACEHOLDER =
  'Until then (OD-W8-12 placeholder) records are retained under this deferred class, never purged automatically, nothing is deleted by a retention job, and the schema refuses DELETE; the Operations participant reports these records held and erases nothing (G-OPS-001-1). Activated, with a window and an ADR-0017 deletion path, by one reviewed registry change.';

/**
 * One Operations table under the OD-W8-12 deferral (FIX-OPS-001 decision D-13; founder round 23:
 * a deferred retention class for every operations table). Each class states its own reason.
 */
const operationsRecord = (
  id: string,
  table: string,
  classification: DataClassification,
  description: string,
  reason: string,
): DeferredRetentionClass =>
  Object.freeze({
    id,
    owner: OPERATIONS_OWNER,
    table,
    classification,
    description,
    status: 'deferred',
    reason: `${reason} ${OD_W8_12_PLACEHOLDER}`,
    blockedBy: OPERATIONS_RECORD_BLOCKER,
  });

const GROWTH_OWNER = '@fixora/domain-growth';
const GROWTH_RECORD_BLOCKER =
  'OD-W9-21 periods (counsel in the OD-W9-22 marketing-and-analytics annex; FD-14 follow-up F-4)';

/** The OD-W9-21 placeholder, as the Wave 9 register states it, closing every growth reason. */
const OD_W9_21_PLACEHOLDER =
  'Until then (OD-W9-21 placeholder): Deferred retention class: nothing is deleted by a job; erasure removes person-linked rows and keeps only de-identified counts. The schema refuses DELETE and TRUNCATE until the FIX-GROW-004 erasure participant relaxes the guards it needs (ADR-0017). Activated, with a window, by one reviewed registry change.';

/**
 * One Growth table under the OD-W9-21 deferral (FIX-GROW-001 decision D-17; founder round 27).
 * Each class states its own reason.
 */
const growthRecord = (
  id: string,
  table: string,
  classification: DataClassification,
  description: string,
  reason: string,
): DeferredRetentionClass =>
  Object.freeze({
    id,
    owner: GROWTH_OWNER,
    table,
    classification,
    description,
    status: 'deferred',
    reason: `${reason} ${OD_W9_21_PLACEHOLDER}`,
    blockedBy: GROWTH_RECORD_BLOCKER,
  });

const INTELLIGENCE_OWNER = '@fixora/domain-intelligence';
const INTELLIGENCE_RECORD_BLOCKER =
  'OD-W9-21 periods (counsel in the OD-W9-22 marketing-and-analytics annex; FD-14 follow-up F-4)';

/** The OD-W9-21 placeholder, as the Wave 9 register states it, closing every intelligence reason. */
const OD_W9_21_INTELLIGENCE_PLACEHOLDER =
  'Until then (OD-W9-21 placeholder): Deferred retention class: nothing is deleted by a job; erasure removes person-linked rows and keeps only de-identified counts. Activated, with a window, by one reviewed registry change.';

/**
 * One Intelligence table under the OD-W9-21 deferral (FIX-INT-001 decision D-15; founder round 27).
 * Each class states its own reason.
 */
const intelligenceRecord = (
  id: string,
  table: string,
  classification: DataClassification,
  description: string,
  reason: string,
): DeferredRetentionClass =>
  Object.freeze({
    id,
    owner: INTELLIGENCE_OWNER,
    table,
    classification,
    description,
    status: 'deferred',
    reason: `${reason} ${OD_W9_21_INTELLIGENCE_PLACEHOLDER}`,
    blockedBy: INTELLIGENCE_RECORD_BLOCKER,
  });

const FULFILLMENT_OWNER = '@fixora/domain-marketplace-fulfillment';
const FULFILLMENT_RECORD_BLOCKER =
  'OD-FUL-RET-01 period (founder with counsel; FD-14, OD-W5-11, G-FUL-DEL-1)';

/** The OD-FUL-RET-01 placeholder, as the Wave 4 register states it, closing every fulfillment reason. */
const OD_FUL_RET_01_PLACEHOLDER =
  'Until then (OD-FUL-RET-01 placeholder) records are retained under this deferred class, never purged automatically, nothing is deleted by a retention job, and the account-deletion run reports them held and erases nothing (G-FUL-DEL-1). Activated, with a window and an ADR-0017 deletion path, by one reviewed registry change.';

/**
 * One Marketplace Fulfillment table under the OD-FUL-RET-01 deferral (G-FUL-DEL-1; registered
 * 2026-11-29: the eleven tables shipped with migrations 0041, 0042 and 0047 without a class). Each
 * class states its own reason, including exactly which changes its schema refuses.
 */
const fulfillmentRecord = (
  id: string,
  table: string,
  classification: DataClassification,
  description: string,
  reason: string,
  blockedBy: string = FULFILLMENT_RECORD_BLOCKER,
): DeferredRetentionClass =>
  Object.freeze({
    id,
    owner: FULFILLMENT_OWNER,
    table,
    classification,
    description,
    status: 'deferred',
    reason: `${reason} ${OD_FUL_RET_01_PLACEHOLDER}`,
    blockedBy,
  });

/** The reason of an aggregate root of FIX-FUL-001: its schema refuses DELETE and TRUNCATE. */
const FULFILLMENT_ROOT_REASON =
  'How long Fulfillment records are kept, and what an account deletion does to them, is OD-FUL-RET-01 (founder with counsel; FD-14 names no period for them). The schema refuses DELETE and TRUNCATE on this table (history is kept).';

/** The reason of an append-only Fulfillment record: its schema refuses UPDATE, DELETE and TRUNCATE. */
const FULFILLMENT_APPEND_ONLY_REASON =
  'How long Fulfillment records are kept, and what an account deletion does to them, is OD-FUL-RET-01 (founder with counsel; FD-14 names no period for them). The schema refuses UPDATE, DELETE and TRUNCATE on this table (append only).';

/**
 * The registered classes, in run order: the FD-14 statement 8 windows that are decided (consumer
 * markers since FIX-ID-004 stated the redelivery horizon), then the webhook receipt markers, whose
 * 30 days FD-14 makes conditional on a provider's redelivery horizon nothing bounds yet. Frozen to the leaves.
 */
export const RETENTION_CLASSES: RetentionRegistry = Object.freeze([
  Object.freeze({
    id: 'http-idempotency-key',
    owner: '@fixora/platform-idempotency',
    table: 'platform.idempotency_records',
    classification: 'CONFIDENTIAL',
    description:
      'Stored HTTP idempotency records (operation http:*): the stored response and the verified identity of the caller; expire 30 days from creation.',
    status: 'active',
    window: Object.freeze({ days: 30 }),
    source: FD14_STATEMENT_8,
    sourceText: 'stored HTTP idempotency keys 30 days',
    operation: 'HTTP_IDEMPOTENCY_RETENTION',
  }),
  Object.freeze({
    id: 'delivered-outbox-event',
    owner: '@fixora/platform-outbox',
    table: 'platform.outbox_events',
    classification: 'CONFIDENTIAL',
    description:
      'Delivered outbox rows and their event payloads; expire 30 days after published_at. Unpublished and parked rows never expire.',
    status: 'active',
    window: Object.freeze({ days: 30 }),
    source: FD14_STATEMENT_8,
    sourceText:
      'Delivered outbox rows and consumer and webhook duplicate-check markers are kept 30 days',
    operation: 'DELIVERED_OUTBOX_RETENTION',
  }),
  Object.freeze({
    id: 'resolved-job-failure',
    owner: '@fixora/platform-outbox',
    table: 'platform.job_failures',
    classification: 'INTERNAL',
    description:
      'Resolved persistent failure records (stable codes and correlation); expire one year after resolved_at. Open records never expire.',
    status: 'active',
    window: Object.freeze({ years: 1 }),
    source: FD14_STATEMENT_8,
    sourceText: 'resolved failure records one year',
    operation: 'RESOLVED_JOB_FAILURE_RETENTION',
  }),
  Object.freeze({
    id: 'consumer-dedupe-marker',
    owner: '@fixora/platform-idempotency',
    table: 'platform.idempotency_records',
    classification: 'INTERNAL',
    description:
      'Processed-event markers of event consumers (operation event-consumer:*), stamped at the claim; expire 30 days after it. Activated by FIX-ID-004 (D13): the dispatcher and the consumer runner redeliver within minutes, and a delivered outbox row expires 30 days after delivery, before any marker written at or after it.',
    status: 'active',
    window: Object.freeze({ days: 30 }),
    source: FD14_STATEMENT_8,
    sourceText:
      'Delivered outbox rows and consumer and webhook duplicate-check markers are kept 30 days',
    operation: 'CONSUMER_MARKER_RETENTION',
  }),
  Object.freeze({
    id: 'supply-aggregate-operation',
    owner: '@fixora/domain-marketplace-supply',
    table: 'supply.aggregate_operations',
    classification: 'INTERNAL',
    description:
      'Stored idempotency keys of the Marketplace Supply commands (supply.aggregate_operations: aggregate, operation id, command name); expire 30 days after recorded_at. Registered by FIX-SUP-004 (D-12) as FIX-SUP-001 D-17 reads FD-14 statement 8: a domain operation key is a stored idempotency key.',
    status: 'active',
    window: Object.freeze({ days: 30 }),
    source: FD14_STATEMENT_8,
    sourceText: 'stored HTTP idempotency keys 30 days',
    operation: 'SUPPLY_AGGREGATE_OPERATION_RETENTION',
  }),
  Object.freeze({
    id: 'fulfillment-aggregate-operation',
    owner: '@fixora/domain-marketplace-fulfillment',
    table: 'fulfillment.aggregate_operations',
    classification: 'INTERNAL',
    description:
      'Stored idempotency keys of the Marketplace Fulfillment commands, jobs and consumers (fulfillment.aggregate_operations: aggregate, operation id, command name); expire 30 days after recorded_at. Registered by FIX-FUL-004 (D-16) as FIX-FUL-001 D-13 and FIX-SUP-004 D-12 read FD-14 statement 8: a domain operation key is a stored idempotency key.',
    status: 'active',
    window: Object.freeze({ days: 30 }),
    source: FD14_STATEMENT_8,
    sourceText: 'stored HTTP idempotency keys 30 days',
    operation: 'FULFILLMENT_AGGREGATE_OPERATION_RETENTION',
  }),
  Object.freeze({
    id: 'webhook-receipt-marker',
    owner: '@fixora/platform-idempotency',
    table: 'platform.idempotency_records',
    classification: 'INTERNAL',
    description:
      'Receipt markers of verified payment webhooks (operation webhook:payments.*), stamped at the claim; expire 30 days after it. Activated by G-COM-006-2 (ADR-0021 SC-9) from the stated horizons in docs/01-business/founder-decisions/payment-provider-evidence-2026-12.md, criterion 5: Stripe retries for up to 3 days and its Dashboard resends for 15; its 30-day command-line resend is not used.',
    status: 'active',
    window: Object.freeze({ days: 30 }),
    source: FD14_STATEMENT_8,
    sourceText:
      'Delivered outbox rows and consumer and webhook duplicate-check markers are kept 30 days',
    operation: 'WEBHOOK_RECEIPT_RETENTION',
  }),
  Object.freeze({
    id: 'other-webhook-receipt-marker',
    owner: '@fixora/platform-idempotency',
    table: 'platform.idempotency_records',
    classification: 'INTERNAL',
    description:
      'Receipt markers of verified email and partner webhooks (operations webhook:messaging.* and webhook:integrations.*).',
    status: 'deferred',
    reason:
      "FD-14 keeps a marker 30 days only provided the provider's redelivery horizon is shorter; no horizon is recorded for the email provider or a partner, so these markers keep a null expires_at.",
    blockedBy: "each sender's stated redelivery horizon, recorded with its source",
  }),
  Object.freeze({
    id: 'identity-privacy-export',
    owner: '@fixora/domain-customer-identity',
    table: 'identity.export_requests',
    classification: 'RESTRICTED',
    description:
      'Finished privacy-export bundles (FIX-ID-006 Part C): a READY request whose ready_at is past the window becomes EXPIRED; the cleanup pass then deletes the private bundle and section objects. The row keeps ids, states and instants only. Activated after the owner-cued composition of the export storage and jobs on Development and Staging (2026-11-22); where no export storage is composed no request exists, so the class finds nothing.',
    status: 'active',
    window: Object.freeze({ days: 7 }),
    source: FOUNDER_ROUND_15_OD_ID_006_02,
    sourceText: 'deleted 7 days after it is ready',
    operation: 'PRIVACY_EXPORT_RETENTION',
  }),
  Object.freeze({
    id: 'diagnosis-raw-media',
    owner: '@fixora/domain-diagnosis-ai',
    table: 'diagnosis.media_assets',
    classification: 'RESTRICTED',
    description:
      'Raw diagnosis media (uploaded video and the extracted audio track, retention_policy DIAGNOSTIC_RAW_MEDIA) of a closed or cancelled case. Photos, key frames and processed outputs are kept with the home record and are not in this class. Its operation records deletion intents (ADR-0017 phase 1, "intents recorded"); a hard delete happens only after Trust & Risk clears the intent past its veto window.',
    status: 'deferred',
    reason:
      'FD-14 statement 5 (raw diagnosis video and audio deleted one year after the job closes, unless held) is decided, but nothing may be deleted in a real environment before OD-0011-2 (deletion timing and erasure semantics, founder with counsel) is answered. The class is activated, with the window { years: 1 } cited to FD-14 statement 5 and its operation bound, by one reviewed registry change together with the first activation of the trust-risk.deletion-veto-window policy version, an owner action (FIX-DIAG-008 Q-8).',
    blockedBy:
      'OD-0011-2 (founder with counsel) and the owner activating a veto-window policy version',
  }),
  // FIX-SVC-001 (D-14): every table of the service schema, deferred
  serviceRecord(
    'service-work-order',
    'service.work_orders',
    'CONFIDENTIAL',
    'Work orders: the professional work record of one Fulfillment assignment (references and state only).',
  ),
  serviceRecord(
    'service-technician-finding',
    'service.technician_findings',
    'CONFIDENTIAL',
    "Technician-confirmed findings at a home, with the technician's own text (append only).",
  ),
  serviceRecord(
    'service-scope-version',
    'service.scope_versions',
    'CONFIDENTIAL',
    'Immutable, numbered versions of the work authorised on a work order (no amount, OD-W5-04).',
  ),
  serviceRecord(
    'service-scope-confirmation',
    'service.scope_confirmations',
    'INTERNAL',
    "The technician's confirmation of one scope version (ids and instants only).",
  ),
  serviceRecord(
    'service-scope-change',
    'service.scope_changes',
    'CONFIDENTIAL',
    "Proposed changes between scope versions and the homeowner's decision on each.",
  ),
  serviceRecord(
    'service-work-task',
    'service.work_tasks',
    'CONFIDENTIAL',
    'Tasks performed at a home under a scope version (append only).',
  ),
  serviceRecord(
    'service-installed-part',
    'service.installed_parts',
    'CONFIDENTIAL',
    'Parts installed at a home, with make, model and serial number where recorded (append only).',
  ),
  serviceRecord(
    'service-completion-evidence',
    'service.completion_evidence',
    'RESTRICTED',
    'Metadata of private work-order evidence objects (before, after, scope-change, completion); the objects themselves follow the same deferral.',
  ),
  serviceRecord(
    'service-technician-completion',
    'service.technician_completions',
    'INTERNAL',
    "The technician's completion of a work order (ids and instants only).",
  ),
  serviceRecord(
    'service-customer-signoff',
    'service.customer_signoffs',
    'CONFIDENTIAL',
    "The homeowner's sign-off of a technician completion.",
  ),
  serviceRecord(
    'service-outcome',
    'service.service_outcomes',
    'CONFIDENTIAL',
    'The final outcome of a work order, with an optional summary (append only).',
  ),
  // FIX-SVC-002 review M3 (migration `_service-rejection-path-and-completion-decision.sql`): the path after a rejected scope change (OD-W5-06)
  serviceRecord(
    'service-rejection-path-choice',
    'service.rejection_path_choices',
    'INTERNAL',
    "The technician's recorded path after a rejected scope change and the person who confirmed it (ids, a closed code and instants).",
  ),
  // FIX-SVC-006 D-13 (migration `_service-scope-price.sql`): the technician-confirmed price of a scope version (OD-W6-04 option A)
  serviceRecord(
    'service-scope-version-price',
    'service.scope_version_prices',
    'CONFIDENTIAL',
    'The technician-confirmed price of an immutable scope version: its total and currency (ADR-0018 amounts; append only).',
  ),
  serviceRecord(
    'service-scope-version-price-line',
    'service.scope_version_price_lines',
    'CONFIDENTIAL',
    "The lines of a scope version's price, one per kind (labor, materials), each an amount and currency (append only).",
  ),
  // FIX-HO-014 Part 3 (migration `_service-customer-concerns.sql`): the homeowner's statement of a
  // problem with completed work (OD-W7-07 option A), a work-order record under the OD-W5-11 deferral
  // (review m3: the command's 200 answer carries the statement, so the HTTP idempotency record keeps
  // a copy for 30 days under the active `http-idempotency-key` class, FD-14 statement 8, as the
  // technician's finding answer does; a counsel follow-up under G-HO-014-1)
  serviceRecord(
    'service-customer-concern',
    'service.customer_concerns',
    'CONFIDENTIAL',
    "The homeowner's statements of a problem with completed work, with the homeowner's own text (append only).",
  ),
  // FIX-SVC-007 D-10 (migration `_service-exception-records.sql`): the records a person must look at
  // (OD-W5-02 option B), deferred until counsel and the owner name a period (OD-W8-12)
  ...(
    [
      [
        'service-needs-person-record',
        'service.needs_person_records',
        'Consumer refusals a person must resolve: a work order that could not be created for an assignment, an arrival the live appointment no longer shows (ids, closed codes and instants; append only).',
      ],
      [
        'service-refused-completion',
        'service.refused_completions',
        'Completion attempts refused because the completion conditions are not configured, with the closed basis (ids, closed codes and instants; append only).',
      ],
    ] as const
  ).map(([id, table, description]) =>
    Object.freeze({
      id,
      owner: SERVICE_OWNER,
      table,
      classification: 'INTERNAL' as const,
      description,
      status: 'deferred' as const,
      reason:
        'Founder round 23 (OD-W8-12 option A), with founder round 17 (OD-W5-11 option A) for the work-order records they belong to, keeps these records under a deferred retention class until counsel and the owner name a period; nothing is purged by a job and the schema refuses UPDATE, DELETE and TRUNCATE. Activated, with a window and an ADR-0017 deletion path, by one reviewed registry change.',
      blockedBy: 'OD-W8-12 period (counsel with the owner)',
    }),
  ),
  Object.freeze({
    id: 'service-aggregate-operation',
    owner: SERVICE_OWNER,
    table: 'service.aggregate_operations',
    classification: 'INTERNAL',
    description:
      'Stored idempotency keys of the Service Execution commands and consumers (service.aggregate_operations: aggregate, operation id, command name); expire 30 days after recorded_at. Activated by FIX-SVC-004 (D-12) as FIX-SUP-004 D-12 and FIX-FUL-004 D-16 read FD-14 statement 8: a domain operation key is a stored idempotency key.',
    status: 'active',
    window: Object.freeze({ days: 30 }),
    source: FD14_STATEMENT_8,
    sourceText: 'stored HTTP idempotency keys 30 days',
    operation: 'SERVICE_AGGREGATE_OPERATION_RETENTION',
  }),
  // FIX-COM-001 (D-14): every table of the commerce schema, deferred
  commerceRecord(
    'commerce-payment',
    'commerce.payments',
    'CONFIDENTIAL',
    'Customer payments: payer, payee, provider reference and state (references only).',
  ),
  commerceRecord(
    'commerce-payment-authorization',
    'commerce.payment_authorizations',
    'CONFIDENTIAL',
    'Card holds the provider confirmed, with their amounts (append only).',
  ),
  commerceRecord(
    'commerce-payment-capture',
    'commerce.payment_captures',
    'CONFIDENTIAL',
    'Money the provider captured, with its amount (append only).',
  ),
  commerceRecord(
    'commerce-platform-fee',
    'commerce.platform_fees',
    'CONFIDENTIAL',
    "Fixora's platform fee on a capture, with the policy version and rate it was computed from (append only).",
  ),
  commerceRecord(
    'commerce-payee-amount',
    'commerce.payee_amounts',
    'CONFIDENTIAL',
    "The contractor company's share of a capture, the rest after the fee (append only).",
  ),
  commerceRecord(
    'commerce-processing-fee',
    'commerce.processing_fees',
    'CONFIDENTIAL',
    "The card processing fee the provider charged on a capture, absorbed from the contractor company's share (append only).",
  ),
  commerceRecord(
    'commerce-refund',
    'commerce.refunds',
    'CONFIDENTIAL',
    'Refunds of payments, requested and completed.',
  ),
  commerceRecord(
    'commerce-dispute',
    'commerce.disputes',
    'CONFIDENTIAL',
    'Disputes the provider reported on payments.',
  ),
  commerceRecord(
    'commerce-payout',
    'commerce.payouts',
    'CONFIDENTIAL',
    'Payouts of payee shares to contractor companies.',
  ),
  commerceRecord(
    'commerce-payout-adjustment',
    'commerce.payout_adjustments',
    'CONFIDENTIAL',
    'Signed changes to what a payout pays (append only).',
  ),
  commerceRecord(
    'commerce-reconciliation-item',
    'commerce.reconciliation_items',
    'CONFIDENTIAL',
    "Mismatches between Fixora's records and the provider's, resolved by a person.",
  ),
  commerceRecord(
    'commerce-provider-event',
    'commerce.provider_events',
    'CONFIDENTIAL',
    'Normalised provider events: identifiers, kind and instants, no payload (append only).',
  ),
  commerceRecord(
    'commerce-customer-payment-profile-reference',
    'commerce.customer_payment_profile_references',
    'CONFIDENTIAL',
    "The provider's customer identifier of a payer, no payment method (append only).",
  ),
  // FIX-COM-002 (plan D-3; migration 0071): what a command asked the provider for, a financial record
  commerceRecord(
    'commerce-provider-call-intent',
    'commerce.provider_call_intents',
    'CONFIDENTIAL',
    'What a Commerce command asked the payment provider for, recorded before the call under its operation id, and its resolution (no row deleted).',
  ),
  // FIX-COM-004 Part 1 (plan D-9, D-10, D-14; migration 0082): Commerce's records of consumed facts
  commerceRecord(
    'commerce-payout-claim-hold',
    'commerce.payout_claim_holds',
    'CONFIDENTIAL',
    'The payout hold an open Trust & Risk claim places on its work order, from CLAIM_OPENED and CLAIM_CLOSED: references and instants only (no row deleted).',
  ),
  commerceRecord(
    'commerce-work-order-service-fact',
    'commerce.work_order_service_facts',
    'INTERNAL',
    'Completion and sign-off facts of Service Execution events, the inputs of payout eligibility: references and instants only (append only).',
  ),
  // FIX-COM-004 Part 2 (plan P2-D2; migration 0092): the fact a verified payment webhook carried
  commerceRecord(
    'commerce-provider-event-fact',
    'commerce.provider_event_facts',
    'CONFIDENTIAL',
    'The provider fact a verified payment webhook carried, kept with its provider event: subject, outcome, the echoed operation id, the request a payout names itself, the ask it joined and what the recorder did (append only).',
  ),
  commerceRecord(
    'commerce-provider-event-fact-amount',
    'commerce.provider_event_fact_amounts',
    'CONFIDENTIAL',
    'The amount the provider reported in a verified payment webhook fact (append only).',
  ),
  commerceRecord(
    'commerce-reconciliation-item-operation',
    'commerce.reconciliation_item_operations',
    'INTERNAL',
    'The provider-call operation a reconciliation item opened for an already resolved intent is about: ids only (append only).',
  ),
  // FIX-COM-004 Part 3 (plan P3-D8; migration 0113): the provider sweep's records
  commerceRecord(
    'commerce-provider-event-fact-sweep',
    'commerce.provider_event_fact_sweeps',
    'INTERNAL',
    'What the provider sweep concluded about one kept provider fact: the restored ask, the recomputed person flag, the settlement, the outcome and its item or reason; ids, codes and instants only (append only).',
  ),
  commerceRecord(
    'commerce-provider-call-read-attempt',
    'commerce.provider_call_read_attempts',
    'INTERNAL',
    'Each examination of an unknown provider call by the provider sweep and what it found: ids, codes and instants only (append only).',
  ),
  // G-COM-005-2 (migration 0149): the provider sweep's failed attempts on a kept dispute
  commerceRecord(
    'commerce-provider-event-fact-sweep-failure',
    'commerce.provider_event_fact_sweep_failures',
    'INTERNAL',
    'Each failed attempt of the provider sweep to apply one kept dispute: ids, a stable code and instants only (append only).',
  ),
  // G-COM-005-5 (migration 0161): what a staff check of a payment's disputes found
  commerceRecord(
    'commerce-dispute-check',
    'commerce.dispute_checks',
    'CONFIDENTIAL',
    "What the payment provider showed when a staff member asked for every dispute of a payment: the staff member's internal id, a closed code and instants (append only).",
  ),
  // G-COM-005-16 (migration 0175): what the bank gave back, as such a check showed it
  commerceRecord(
    'commerce-dispute-check-return',
    'commerce.dispute_check_returns',
    'CONFIDENTIAL',
    'What the bank gave back in all, as the payment provider showed it when a staff member asked for every dispute of a payment (append only).',
  ),
  // FIX-COM-002 Part 3 (plan P3-D4, P3-D7, P3-D15; migration 0117): a payee's provider reference and a
  // person's payout release requests, financial records
  commerceRecord(
    'commerce-payee-provider-reference',
    'commerce.payee_provider_references',
    'CONFIDENTIAL',
    "The payment provider's opaque reference of a payee company, the provider account a payout is sent to; no bank or account field (append only).",
  ),
  commerceRecord(
    'commerce-payout-release-intent',
    'commerce.payout_release_intents',
    'CONFIDENTIAL',
    'What a person asked the payment provider to pay out, recorded before the call under its operation id, with the rule version it used, who asked, and its resolution (no row deleted).',
  ),
  // G-COM-005-9 (migration 0153): a second person's request to send a release again
  commerceRecord(
    'commerce-payout-release-repeat',
    'commerce.payout_release_repeats',
    'CONFIDENTIAL',
    "A second staff member's request to send a payout release again that the provider did not take: who released, who asked, when, and the result (no row deleted).",
  ),
  // G-COM-002-1 (plan D-3; migration 0127): the asks of a payer's customer reference at the provider
  commerceRecord(
    'commerce-customer-reference-intent',
    'commerce.customer_reference_intents',
    'CONFIDENTIAL',
    "What a payer's card entry asked the payment provider for when it created the payer's customer reference on the payee's account, recorded before the call under its operation id, with its resolution; no reference, card or bank field (no row deleted).",
  ),
  // FIX-COM-002 Part 11 (plan P11-D3; migration 0146): the asks of a payee company's provider account
  commerceRecord(
    'commerce-payee-onboarding-intent',
    'commerce.payee_onboarding_intents',
    'CONFIDENTIAL',
    "What a staff member asked the payment provider for when it created a payee company's provider account, recorded before the call under its operation id, with who asked and its resolution; no reference, address or bank field (no row deleted).",
  ),
  commerceRecord(
    'commerce-payee-setup-person',
    'commerce.payee_setup_people',
    'CONFIDENTIAL',
    "Which staff members had a hand in setting up a payee company's account at the payment provider, and since when, so that none of them releases its payouts (no row deleted).",
  ),
  // G-COM-002-31 (migration 0162): the failures in a row of a scheduled check
  commerceRecord(
    'commerce-check-failure',
    'commerce.check_failures',
    'INTERNAL',
    'How often in a row a scheduled check of payments or of one payout failed: a check name, a payout id, a number, a stable code and instants only (no row deleted).',
  ),
  // FIX-COM-005 box 4 (migration 0169): the ways out for a payment that no command could move
  commerceRecord(
    'commerce-kept-hold-charge',
    'commerce.kept_hold_charges',
    'CONFIDENTIAL',
    'The amount staff decided to charge of the card hold of a job that ended unfinished: the hold, the limit, the amount and the id of the job record that shows the work (append only).',
  ),
  commerceRecord(
    'commerce-kept-hold-decision',
    'commerce.kept_hold_decisions',
    'CONFIDENTIAL',
    'What staff decided about such a hold: freed or charged, who proposed, who confirmed and when. Ids, codes and instants only: the reason in staff words is in the audit record (no row deleted).',
  ),
  commerceRecord(
    'commerce-false-charge-review',
    'commerce.false_charge_reviews',
    'CONFIDENTIAL',
    'Which two staff members found at the provider that a reported charge of an ended payment is false, and when: ids and instants only (no row deleted).',
  ),
  commerceRecord(
    'commerce-item-settlement',
    'commerce.item_settlements',
    'CONFIDENTIAL',
    'How an alert about money ended outside Fixora: what one staff member found, in fixed words, and which second one confirmed it. Ids, codes, a digest and instants only: the reason in staff words is in the audit record (no row deleted).',
  ),
  commerceRecord(
    'commerce-payout-list-check',
    'commerce.payout_list_checks',
    'CONFIDENTIAL',
    "When the payment provider's list of payouts of a company's account was last read, and whether to its end: ids and an instant only (no row deleted).",
  ),
  commerceRecord(
    'commerce-found-payout',
    'commerce.found_payouts',
    'CONFIDENTIAL',
    "A payout in the payment provider's list that nothing in Fixora names: the provider's own reference, its amount, when it was made, and the item that told staff of it (no row deleted).",
  ),
  commerceRecord(
    'commerce-hold-look',
    'commerce.hold_looks',
    'CONFIDENTIAL',
    "What the payment provider's record showed of a card hold that was not charged yet, until when it is kept, and the item that told staff of its end: ids, codes and instants only (no row deleted).",
  ),
  commerceRecord(
    'commerce-request-confirmer',
    'commerce.request_confirmers',
    'CONFIDENTIAL',
    'Which staff member confirmed what became of a request for a hold, a charge, a release, a refund or a payout, or sent it once more, and when. Ids and instants only (no row deleted).',
  ),
  commerceRecord(
    'commerce-refund-check',
    'commerce.refund_checks',
    'CONFIDENTIAL',
    'What the payment provider showed when a staff member asked about a refund that did not go through: who asked, when, and whether nothing was paid that Fixora does not know of. Ids, a yes or no and instants only (no row deleted).',
  ),
  commerceRecord(
    'commerce-not-taken-read',
    'commerce.not_taken_reads',
    'CONFIDENTIAL',
    'What the payment provider showed when a staff member asked whether a request with an unknown outcome ever arrived: who asked, when, and yes or no. Ids and instants only (no row deleted).',
  ),
  commerceRecord(
    'commerce-not-taken-read-hold',
    'commerce.not_taken_read_holds',
    'CONFIDENTIAL',
    'Which card holds of a request the payment provider showed in such a read: the opaque references of the provider only (no row deleted).',
  ),
  commerceRecord(
    'commerce-not-taken-confirmation',
    'commerce.not_taken_confirmations',
    'CONFIDENTIAL',
    'The second staff member who confirmed that a request never arrived at the payment provider, by which read, and when. Ids and instants only (no row deleted).',
  ),
  commerceRecord(
    'commerce-payout-outcome-review',
    'commerce.payout_outcome_reviews',
    'CONFIDENTIAL',
    'Which staff member read at the provider what became of a payout whose reports contradict each other, what it showed, and who confirmed it: ids, codes and instants only (no row deleted).',
  ),
  commerceRecord(
    'commerce-payee-status-reading',
    'commerce.payee_status_readings',
    'CONFIDENTIAL',
    'What the payment provider answered about the account of a payee company, and when it was asked: ids, one status word and instants only (no row deleted).',
  ),
  commerceRecord(
    'commerce-payee-status-item',
    'commerce.payee_status_items',
    'CONFIDENTIAL',
    'Which payee company an item about its account status concerns: ids, the provider key and an instant only (no row deleted).',
  ),
  commerceRecord(
    'commerce-unreadable-provider-event',
    'commerce.unreadable_provider_events',
    'CONFIDENTIAL',
    'An authentic payment provider event Fixora could not read: its id, type and account and the item that tells a person, never its content (no row deleted).',
  ),
  commerceRecord(
    'commerce-refund-confirmation',
    'commerce.refund_confirmations',
    'CONFIDENTIAL',
    'What the payment provider really gave back for a refund that two staff members settled: the amount, who asked, who confirmed, by which read, and when (no row deleted).',
  ),
  commerceRecord(
    'commerce-refund-take-back',
    'commerce.refund_take_backs',
    'CONFIDENTIAL',
    'A refund recorded as paid that failed at the payment provider afterwards: the two staff members who took the record back, by which read, and when. Ids and instants only (no row deleted).',
  ),
  commerceRecord(
    'commerce-found-refund',
    'commerce.found_refunds',
    'CONFIDENTIAL',
    'A paid refund that the payment provider keeps and Fixora never asked for: the amount, the provider reference, who asked for the list, and when (no row deleted).',
  ),
  commerceRecord(
    'commerce-found-refund-record',
    'commerce.found_refund_records',
    'CONFIDENTIAL',
    'Which refund two staff members recorded from what the payment provider showed: who asked, who confirmed, the provider reference, and when (no row deleted).',
  ),
  commerceRecord(
    'commerce-found-refund-look',
    'commerce.found_refund_looks',
    'CONFIDENTIAL',
    'That a later look at the payment provider did not show such a recorded refund as paid: what it showed, who asked, and when. Ids, a code and instants only (no row deleted).',
  ),
  commerceRecord(
    'commerce-found-refund-take-back',
    'commerce.found_refund_take_backs',
    'CONFIDENTIAL',
    'That such a recorded refund failed at the payment provider afterwards and its record was taken back: who looked, who had recorded it, who confirmed, and when. Ids, a code and instants only (no row deleted).',
  ),
  commerceRecord(
    'commerce-refund-outside-record',
    'commerce.refund_outside_records',
    'CONFIDENTIAL',
    'Money of a refund that the payment provider did not pay out and that staff gave back another way: the day, the amount, the reference, who wrote it down, and when (no row deleted).',
  ),
  commerceRecord(
    'commerce-refund-outside-decision',
    'commerce.refund_outside_decisions',
    'CONFIDENTIAL',
    'What became of a record of money given back another way: confirmed by a second staff member or withdrawn, who both are, and when. Ids and instants only (no row deleted).',
  ),
  commerceRecord(
    'commerce-refund-fee-reading',
    'commerce.refund_fee_readings',
    'CONFIDENTIAL',
    "What the payment provider showed of Fixora's fee beside its list of refunds: taken and returned. Ids, amounts and instants only (no row deleted).",
  ),
  Object.freeze({
    id: 'commerce-aggregate-operation',
    owner: COMMERCE_OWNER,
    table: 'commerce.aggregate_operations',
    classification: 'INTERNAL',
    description:
      'Stored idempotency keys of the Commerce domain operations (commerce.aggregate_operations: aggregate, operation id, command name); expire 30 days after recorded_at. Activated by FIX-COM-004 Part 4 under the owner decision of 2026-12-24, which covers this table only (FD-14 statement 8 names HTTP keys, not these). Not the payment, refund, payout or provider-call records, which are kept.',
    status: 'active',
    window: Object.freeze({ days: 30 }),
    source: OWNER_2026_12_24_PAYMENT_KEYS,
    sourceText: 'is deleted 30 days after it was saved',
    operation: 'COMMERCE_AGGREGATE_OPERATION_RETENTION',
  }),
  // FIX-ENG-001 (D-13): every table of the engagement schema, deferred
  engagementRecord(
    'engagement-message-template',
    'engagement.message_templates',
    'INTERNAL',
    'Message templates: one Fixora template key per channel (no recipient data).',
    `A template holds no personal data, but it is kept as long as any notification that names one of its versions is kept, so historical sends stay reproducible (Engagement invariant 4); its period therefore follows the notification period OD-W7-14 asks founder and counsel to name. ${OD_W7_14_PLACEHOLDER}`,
  ),
  engagementRecord(
    'engagement-template-version',
    'engagement.template_versions',
    'INTERNAL',
    "Immutable, numbered versions of a template's Fixora-authored wording (append only).",
    `A template version holds no personal data, but a notification names the version it rendered (Engagement invariant 4), so the version is kept as long as such a notification; its period follows the notification period of OD-W7-14. ${OD_W7_14_PLACEHOLDER}`,
  ),
  engagementRecord(
    'engagement-notification',
    'engagement.notifications',
    'CONFIDENTIAL',
    'Transactional notices: which user was told what kind of thing, about which record, on which channel (no content, no address).',
    `How long notifications are kept is OD-W7-14 (founder with counsel; FD-14 statement 8 covers outbox and dedupe markers, not engagement records). Removal on account erasure is not a retention period: it follows ADR-0017 through the erasure participant FIX-ENG-004 owns. ${OD_W7_14_PLACEHOLDER}`,
  ),
  engagementRecord(
    'engagement-delivery-attempt',
    'engagement.delivery_attempts',
    'CONFIDENTIAL',
    "Attempts to deliver a notification, with the provider's opaque message reference and the outcome code.",
    `How long delivery attempts and provider message references are kept, including at the provider, is OD-W7-14 (founder with counsel); no provider holds real users' data meanwhile. ${OD_W7_14_PLACEHOLDER}`,
  ),
  engagementRecord(
    'engagement-preference-projection',
    'engagement.preference_projections',
    'CONFIDENTIAL',
    "A projection of Customer & Identity's communication preferences (never the authority).",
    `The projection copies Customer & Identity preferences, which Identity erases with the account (migration 0006); its removal on account erasure follows ADR-0017 through the erasure participant FIX-ENG-004 owns, and account erasure must not be activated for real users before it exists (docs/runbooks/account-erasure.md). What remains open under OD-W7-14 is only how long a projection row is kept while the account lives. ${OD_W7_14_PLACEHOLDER}`,
  ),
  engagementRecord(
    'engagement-suppression',
    'engagement.suppressions',
    'CONFIDENTIAL',
    'Records that a user must not be messaged on a channel (append only; by user reference, never an address).',
    `Whether a suppression must outlive the account, and in what form, is OD-W7-14 (founder with counsel): a suppression kept beyond the account needs counsel's answer. ${OD_W7_14_PLACEHOLDER}`,
  ),
  engagementRecord(
    'engagement-review',
    'engagement.reviews',
    'CONFIDENTIAL',
    'Requests for private feedback to Fixora about one job and their submission (OD-W7-06; never published, no score).',
    `How long a feedback request and its submission are kept is OD-W7-14 (founder with counsel; the review records are named in its question). ${OD_W7_14_PLACEHOLDER}`,
  ),
  engagementRecord(
    'engagement-erasure-intent',
    'engagement.erasure_intents',
    'CONFIDENTIAL',
    "Tombstones of a user's account erasure as Engagement follows it (ADR-0017; FIX-ENG-004 D-12): the user reference, the account intent followed, the phase and its instants.",
    `A tombstone is the record that the user's engagement records were erased; it is kept, like Customer & Identity's deletion intents, and how long is OD-W7-14 (founder with counsel). ${OD_W7_14_PLACEHOLDER}`,
  ),
  // FIX-ENG-006 (plan D-9): the email spend guard's claims; no personal data, deferred
  engagementRecord(
    'engagement-email-send-claim',
    'engagement.email_send_claims',
    'INTERNAL',
    'One row per email send claimed against the configured daily and monthly limits (ADR-0020 spend guard): the idempotency key and the claim instant only; no user, address or provider reference.',
    `The claims hold no personal data, and the guard needs at least the current UTC month of them; how long they are kept beyond that is OD-W7-14 with the other engagement records (founder with counsel). ${OD_W7_14_PLACEHOLDER}`,
  ),
  engagementRecord(
    'engagement-promotional-send',
    'engagement.promotional_sends',
    'CONFIDENTIAL',
    'One row per Growth campaign send request (FIX-ENG-007 D-3, D-5): the campaign recipient, source event, campaign and run ids (bare Growth identifiers), the recipient user, the campaign type and the settled outcome; no address and no message text.',
    `Kept while the campaign recipient is kept, and deleted only by account erasure; how long beyond that is OD-W7-14 with the other engagement records and OD-W9-21 for promotional evidence (FIX-ENG-007 D-14, founder with counsel). ${OD_W7_14_PLACEHOLDER}`,
  ),
  engagementRecord(
    'engagement-marketing-opt-out-request',
    'engagement.marketing_opt_out_requests',
    'CONFIDENTIAL',
    'One row per person who used a marketing unsubscribe link (FIX-ENG-007 D-11): the user, when the link was used, and when the opt-out reached Customer & Identity; no token, no address and no message text.',
    `Kept as the evidence that an opt-out was honoured, and deleted only by account erasure; how long beyond that is OD-W7-14 with the other engagement records and OD-W9-21 for promotional evidence (FIX-ENG-007 D-14, founder with counsel). ${OD_W7_14_PLACEHOLDER}`,
  ),
  engagementRecord(
    'engagement-referral',
    'engagement.referrals',
    'CONFIDENTIAL',
    'One row per referrer (FIX-ENG-008 D-1, D-2): the referrer, the opaque share reference, the state and its instants; no referred person, no name, no address and no message text.',
    `Kept while the referrer's account is kept, and deleted only by account erasure; how long beyond that is OD-W7-14 with the other engagement records and OD-W9-21 for referral records (FIX-ENG-008 D-10, G-ENG-008-5, founder with counsel). ${OD_W7_14_PLACEHOLDER}`,
  ),
  engagementRecord(
    'engagement-referral-attribution',
    'engagement.referral_attributions',
    'CONFIDENTIAL',
    'One row per person who signed up through a referral link (FIX-ENG-008 D-4): the referral, the referred user, the registration event and the instant; read by no route and never shown to the referrer.',
    `Kept for the later reward decision (OD-W9-09), and deleted only by account erasure of the referred person or of the referrer; how long beyond that is OD-W7-14 with the other engagement records and OD-W9-21 for referral records (FIX-ENG-008 D-10, G-ENG-008-5, founder with counsel). ${OD_W7_14_PLACEHOLDER}`,
  ),
  Object.freeze({
    id: 'engagement-aggregate-operation',
    owner: ENGAGEMENT_OWNER,
    table: 'engagement.aggregate_operations',
    classification: 'INTERNAL',
    description:
      'Stored idempotency keys of the Engagement commands, consumers and jobs (engagement.aggregate_operations: aggregate, operation id, command name); expire 30 days after recorded_at. Activated by FIX-ENG-004 (D-13) as FIX-SUP-004 D-12 and FIX-FUL-004 D-16 read FD-14 statement 8: a domain operation key is a stored idempotency key.',
    status: 'active',
    window: Object.freeze({ days: 30 }),
    source: FD14_STATEMENT_8,
    sourceText: 'stored HTTP idempotency keys 30 days',
    operation: 'ENGAGEMENT_AGGREGATE_OPERATION_RETENTION',
  }),
  // FIX-RISK-007 (plan D-12): incidents are kept, deferred, until the founder and counsel name a period
  Object.freeze({
    id: 'risk-incident',
    owner: '@fixora/domain-trust-risk',
    table: 'risk.incidents',
    classification: 'CONFIDENTIAL',
    description:
      'Incidents opened by staff (OD-W5-14): references to a work order and its service request, the approved reason code and its list version, instants and the opener; no free text and no party id.',
    status: 'deferred',
    reason:
      "How long an incident record is kept is OD-RISK-007-01 (founder with counsel; Trust & Risk invariant 5: risk evidence is preserved according to retention and legal policy). Until then every incident is kept, never purged automatically, nothing is deleted by a retention job and the schema refuses DELETE. Account erasure removes nothing here: an incident holds no personal content beyond the opener's internal user id, which erasure keeps anonymous like every audit row (FD-14 statements 2 and 3). Activated, with a window and an ADR-0017 deletion path, by one reviewed registry change.",
    blockedBy: 'OD-RISK-007-01 period (founder with counsel)',
  }),
  // FIX-RISK-008 (plan D-15): complaints and their step history are kept, deferred, until counsel and
  // the founder with counsel name a period (OD-RISK-008-03; review MINOR-1: OD-W6-14 does not name complaints)
  Object.freeze({
    id: 'risk-complaint',
    owner: '@fixora/domain-trust-risk',
    table: 'risk.complaints',
    classification: 'CONFIDENTIAL',
    description:
      'Complaints opened by staff (OD-W6-15 placeholder): references to a work order and its service request, a closed subject kind, the approved category code and its list version, the status and the opener; no free text and no party id.',
    status: 'deferred',
    reason:
      "How long a complaint record is kept is OD-RISK-008-03 (founder with counsel; Trust & Risk invariant 5: risk evidence is preserved according to retention and legal policy). Until then every complaint is kept, never purged automatically, nothing is deleted by a retention job and the schema refuses DELETE. Account erasure removes nothing here: a complaint holds no personal content beyond the opener's internal user id, which erasure keeps anonymous like every audit row (FD-14 statements 2 and 3). Activated, with a window and an ADR-0017 deletion path, by one reviewed registry change.",
    blockedBy: 'OD-RISK-008-03 period (founder with counsel)',
  }),
  Object.freeze({
    id: 'risk-complaint-transition',
    owner: '@fixora/domain-trust-risk',
    table: 'risk.complaint_transitions',
    classification: 'CONFIDENTIAL',
    description:
      'The steps of each complaint (FIX-RISK-008 D-2): the step, the acting person and the operation id; no free text.',
    status: 'deferred',
    reason:
      "Kept with the complaint it records until OD-RISK-008-03 (founder with counsel) names a period; never purged automatically, nothing is deleted by a retention job and the schema refuses DELETE. Account erasure removes nothing here: a step holds no personal content beyond the actor's internal user id, which erasure keeps anonymous like every audit row (FD-14 statements 2 and 3).",
    blockedBy: 'OD-RISK-008-03 period (founder with counsel)',
  }),
  // FIX-RISK-009 (plan D-14): claims, their evidence references and their steps are kept, deferred,
  // until counsel and a CPA name a period for claims records (OD-W6-14)
  ...(
    [
      [
        'risk-claim',
        'risk.claims',
        'Claims opened by staff (OD-W6-16 placeholder): references to a work order, its service request and an optional incident, the status, the governed outcome code and its list version, the opener; no free text, no category, no amount, no party id.',
      ],
      [
        'risk-claim-evidence',
        'risk.claim_evidence',
        'The evidence references of a claim: a work order or an incident by id (never a copy), who recorded it and when.',
      ],
      [
        'risk-claim-transition',
        'risk.claim_transitions',
        'The steps of a claim after OPEN: from and to status, the person, the instant and the operation id.',
      ],
    ] as const
  ).map(([id, table, description]) =>
    Object.freeze({
      id,
      owner: '@fixora/domain-trust-risk',
      table,
      classification: 'CONFIDENTIAL' as const,
      description,
      status: 'deferred' as const,
      reason:
        'How long claims records are kept is OD-W6-14 (counsel with a CPA; FD-14 follow-up F-3; Trust & Risk invariant 5: claim evidence is preserved according to retention and legal policy). Until then every row is kept, never purged automatically, nothing is deleted by a retention job and the schema refuses DELETE. Account erasure removes nothing here: a claim holds references, governed codes, instants and internal user ids, which erasure keeps anonymous like every audit row (FD-14 statements 2 and 3). Activated, with a window and an ADR-0017 deletion path, by one reviewed registry change.',
      blockedBy: 'OD-W6-14 periods (counsel with a CPA; FD-14 follow-up F-3)',
    }),
  ),
  // FIX-RISK-011 (plan D-10): the Commerce payment facts Trust & Risk consumed and the fraud signals
  // derived from them are kept, deferred, until counsel and a CPA name a period for payment records
  // (OD-W6-14)
  ...(
    [
      [
        'risk-payment-fact',
        'risk.payment_facts',
        'CONFIDENTIAL',
        'The Commerce payment facts Trust & Risk consumed (an authorization failure, a declined capture, a capture): a closed kind, work order and payment references, the source event and its instant, the recording system actor; no amount, provider reference or payer.',
      ],
      [
        'risk-fraud-signal',
        'risk.fraud_signals',
        'RESTRICTED',
        'Fraud signals derived from those facts (OD-W6-22 option A, record only): a closed kind, work order and payment references, the source event, the detection instant and the recording system actor; no number, threshold, free text or card data.',
      ],
    ] as const
  ).map(([id, table, classification, description]) =>
    Object.freeze({
      id,
      owner: '@fixora/domain-trust-risk',
      table,
      classification,
      description,
      status: 'deferred' as const,
      reason:
        'How long payment records are kept is OD-W6-14 (counsel with a CPA; FD-14 follow-up F-3; Trust & Risk invariant 5: risk evidence is preserved according to retention and legal policy). Until then every row is kept, never purged automatically, nothing is deleted by a retention job and the schema refuses DELETE. Account erasure removes nothing here: a row holds references, closed codes, instants and a system actor id, and no personal content (FD-14 statements 2 and 3). Activated, with a window and an ADR-0017 deletion path, by one reviewed registry change.',
      blockedBy: 'OD-W6-14 periods (counsel with a CPA; FD-14 follow-up F-3)',
    }),
  ),
  // FIX-COM-006 (plan D-12; ADR-0019 PC-10): the provider-call record is a financial record, deferred
  // like the Commerce records it backs until OD-W6-14 names a period
  ...(
    [
      [
        'payment-provider-call',
        'platform.payment_provider_calls',
        'The provider-call record of ADR-0019: one row per Fixora operation id sent to the payment provider (operation, state, attempt, lease, failure code, provider reference, the provider time of its answer).',
      ],
      [
        'payment-provider-call-amount',
        'platform.payment_provider_call_amounts',
        'The amount asked of and answered by the payment provider for one provider call (ADR-0019 PC-2).',
      ],
      [
        'payment-payout-read',
        'platform.payment_payout_reads',
        'What the payment provider showed when a staff member asked about a payout it never reported on (ADR-0019 PC-5, amendment 2026-12-24; G-COM-002-10).',
      ],
      [
        'payment-call-answer',
        'platform.payment_call_answers',
        'The payment provider own answer to each attempt of a money call, and a second, different customer or payee reference of one request; whether it contradicts what had settled the call, and when Commerce compared it (ADR-0019 PC-9, clarifications 2026-12-24 and 2026-12-25; G-COM-002-13, G-COM-002-28).',
      ],
      [
        'payment-call-answer-amount',
        'platform.payment_call_answer_amounts',
        'The amount the payment provider own answer to one attempt of a money call named (G-COM-005-13).',
      ],
      [
        'payment-closed-call-charge',
        'platform.payment_closed_call_charges',
        'The amount the payment provider showed as charged when a staff member asked about a card hold (FIX-COM-005 box 4).',
      ],
      [
        'payment-closed-call-fee',
        'platform.payment_closed_call_fees',
        'The platform fee the payment provider showed on a charge when a staff member asked about it (G-COM-005-21).',
      ],
      [
        'payment-closed-call-read',
        'platform.payment_closed_call_reads',
        'What the payment provider showed when a staff member asked about a refund whose request was closed without a result (ADR-0019 PC-5, second amendment 2026-12-24; G-COM-005-13).',
      ],
    ] as const
  ).map(([id, table, description]) =>
    Object.freeze({
      id,
      owner: '@fixora/platform-payments',
      table,
      classification: 'CONFIDENTIAL' as const,
      description,
      status: 'deferred' as const,
      reason:
        'The provider-call record backs the Commerce financial records and is kept as long as they are: founder round 18 sent their retention to counsel and a CPA (OD-W6-14; FD-14 follow-up F-3), so until a period is named every row is kept and nothing is purged by a job. Activated, with a window, by one reviewed registry change.',
      blockedBy: 'OD-W6-14 periods (counsel with a CPA; FD-14 follow-up F-3)',
    }),
  ),
  // G-PLAT-EVT-REDELIVER-1 (plan D-2): the operator's event redelivery requests, deferred (no period
  // decided; nothing is purged)
  Object.freeze({
    id: 'event-redelivery-request',
    owner: '@fixora/platform-outbox',
    table: 'platform.event_redeliveries',
    classification: 'INTERNAL',
    description:
      'Operator requests to re-deliver one published event to one named consumer: the event id, the consumer name, the requesting staff user id, the request and completion instants, a status and a stable outcome code; no payload, message or reason.',
    status: 'deferred',
    reason:
      'No period is decided for the operator redelivery requests (G-PLAT-EVT-REDELIVER-1 plan D-2). Until one is, every row is kept, never purged automatically, and nothing is deleted by a retention job. Account erasure removes nothing here: a row holds an event reference, a consumer name, codes, instants and an internal staff user id, which erasure keeps anonymous like every audit row (FD-14 statements 2 and 3). Activated, with a window and an expiry operation, by one reviewed registry change.',
    blockedBy: 'G-PLAT-EVT-REDELIVER-1 period (not decided)',
  }),
  // FIX-HOME-008 (plan D-12): the service-history projections of the home schema, deferred
  ...(
    [
      [
        'home-service-request-link',
        'home.service_request_links',
        'The property and the creator of a Fulfillment service request, projected from SERVICE_REQUESTED: ids and the request instant only (append only).',
      ],
      [
        'home-service-history-entry',
        'home.service_history_entries',
        'One completed work order of a house, projected from WORK_COMPLETED: ids and the completion instant only (append only).',
      ],
      [
        'home-service-history-finding',
        'home.service_history_findings',
        'A reference to a technician finding of a work order, projected from TECHNICIAN_FINDING_RECORDED: never its text (append only).',
      ],
      [
        'home-installed-part-projection',
        'home.installed_part_projections',
        'A part installed in a house, projected from PART_INSTALLED: quantity and instants, no description, make, model or serial (append only).',
      ],
      [
        'home-service-history-outcome',
        'home.service_history_outcomes',
        'The outcome of a work order, projected from SERVICE_OUTCOME_RECORDED: the closed code and its instant, never the summary (append only).',
      ],
      // FIX-SVC-008 (plan D-15): the equipment-fact consumer's ledger, with the same reason
      [
        'home-part-equipment-fact-record',
        'home.part_equipment_fact_records',
        'The record of what the equipment-fact consumer did with one installed part (FIX-SVC-008): ids, the outcome and its closed reason, never a make, model or serial number (append only).',
      ],
    ] as const
  ).map(([id, table, description]) =>
    Object.freeze({
      id,
      owner: '@fixora/domain-home-intelligence',
      table,
      classification: 'CONFIDENTIAL' as const,
      description,
      status: 'deferred' as const,
      reason:
        'The service history stays with the house (FD-14 statement 2) and no period is named for it (FD-14 follow-up F-4); until one is, every row is kept, nothing is purged by a job and the schema refuses UPDATE, DELETE and TRUNCATE. Activating a window needs a migration that relaxes the append-only triggers on this table (they refuse DELETE and TRUNCATE) as well as the reviewed registry change; a registry change alone cannot purge a row.',
      blockedBy:
        'OD-W7-14 period (founder with counsel; FD-14 follow-up F-4; named by the FIX-HOME-008 requirement)',
    }),
  ),
  // FIX-HOME-009 (plan D-16): the homeowner's warranty entries and maintenance records, deferred
  ...(
    [
      [
        'home-warranty',
        'home.warranties',
        'A warranty as the homeowner entered it (FD-13): the user-provided provider name and dates as entered, its subject and provenance; no coverage state (append only).',
      ],
      [
        'home-maintenance-record',
        'home.maintenance_records',
        'Maintenance as the homeowner recorded it: the user-provided description and date as entered, its subject and provenance; no schedule or due state (append only).',
      ],
    ] as const
  ).map(([id, table, description]) =>
    Object.freeze({
      id,
      owner: '@fixora/domain-home-intelligence',
      table,
      classification: 'CONFIDENTIAL' as const,
      description,
      status: 'deferred' as const,
      reason:
        'The records describe the house and stay with it (FD-14 statement 2), and no period is named for them (FD-14 follow-up F-4); until one is, every row is kept, nothing is purged by a job and the schema refuses UPDATE, DELETE and TRUNCATE. What happens to the entered text and the recording person on an account erasure is G-HOME-009-3. Activating a window needs a migration that relaxes the append-only triggers on this table as well as the reviewed registry change; a registry change alone cannot purge a row.',
      blockedBy:
        'OD-W7-14 period (founder with counsel; FD-14 follow-up F-4; named by the FIX-HOME-009 requirement)',
    }),
  ),
  // FIX-ID-008 (plan D-10): the contact address is kept while the account exists, deferred
  Object.freeze({
    id: 'identity-contact-address',
    owner: '@fixora/domain-customer-identity',
    table: 'identity.contact_addresses',
    classification: 'CONFIDENTIAL',
    description:
      "A user's own contact address for delivery (email only, FIX-ID-008) with its verification state; read by Engagement only through GetDeliveryAddress, never copied.",
    status: 'deferred',
    reason:
      'How long a contact address is kept beyond the life of the account is OD-W7-14 (founder with counsel). Removal on account erasure is not a retention period: EraseUserPersonalData deletes it under the ADR-0017 protocol (FIX-ID-008 D-8), the only statement that deletes a row. Until then (OD-W7-14 placeholder) the row is retained under this deferred class, never purged automatically, and nothing is deleted by a retention job. Activated, with a window, by one reviewed registry change.',
    blockedBy: ENGAGEMENT_RECORD_BLOCKER,
  }),
  // FIX-ID-009 (plan section 6.8): the staff role-change proposals, deferred (G-ID-RET-1)
  Object.freeze({
    id: 'identity-role-change-request',
    owner: '@fixora/domain-customer-identity',
    table: 'identity.role_change_requests',
    classification: 'CONFIDENTIAL',
    description:
      'Proposed staff role changes and their decision (OD-W8-04 B): the kind, the subject, the role, the assignment, the status, the proposer and the decider by internal id, and instants; no free text.',
    status: 'deferred',
    reason:
      'No period is named for the record of who proposed and who approved a staff role change; the Customer & Identity per-table retention pass (G-ID-RET-1) has not yet established whether an existing decision covers it. Until then every row is kept, never purged automatically, nothing is deleted by a retention job and the schema refuses DELETE and TRUNCATE. Account erasure removes nothing here: a request holds no personal content beyond internal user ids, which erasure keeps anonymous like every audit row (FD-14 statements 2 and 3). Activated, with a window and an ADR-0017 deletion path, by one reviewed registry change.',
    blockedBy: 'G-ID-RET-1 (the Customer & Identity per-table retention pass; FD-14 follow-up F-4)',
  }),
  // FIX-DIAG-011 (plan D-18): the AI rollout record, deferred (G-DIAG-RET-1)
  Object.freeze({
    id: 'diagnosis-ai-rollout',
    owner: '@fixora/domain-diagnosis-ai',
    table: 'diagnosis.ai_rollouts',
    classification: 'INTERNAL',
    description:
      'The AI rollout record (OD-W9-17): the model, prompt and rule versions the diagnosis analysis runs as per environment, the proposer and the approver by internal id, an opaque evidence reference, the status and instants; no free text.',
    status: 'deferred',
    reason:
      'No period is named for the record of which AI versions ran where and who approved them; the Diagnosis & AI per-table retention pass (G-DIAG-RET-1) has not yet established whether an existing decision covers it. Until then every row is kept, never purged automatically, nothing is deleted by a retention job and the schema refuses DELETE and TRUNCATE. Account erasure removes nothing here: a row holds no personal content beyond internal user ids, which erasure keeps anonymous like every audit row (FD-14 statements 2 and 3). Activated, with a window and an ADR-0017 deletion path, by one reviewed registry change.',
    blockedBy: 'G-DIAG-RET-1 (the Diagnosis & AI per-table retention pass; FD-14 follow-up F-4)',
  }),
  // FIX-DIAG-012 (plan D-7): the AI provider cost record, deferred (G-DIAG-RET-1)
  Object.freeze({
    id: 'diagnosis-ai-provider-call',
    owner: '@fixora/domain-diagnosis-ai',
    table: 'diagnosis.ai_provider_calls',
    classification: 'INTERNAL',
    description:
      'The AI provider cost record (OD-W2-12): one row per billed provider answer with the reported units, the cost in whole micro-US-dollars from the committed price list and the version ids the send ran as; no case, no person, no content, no free text.',
    status: 'deferred',
    reason:
      'No period is named for the record of what the AI provider cost; the Diagnosis & AI per-table retention pass (G-DIAG-RET-1) has not yet established whether an existing decision (the financial record keeping of vendor spend) covers it. Until then every row is kept, never purged automatically, nothing is deleted by a retention job and the schema refuses UPDATE, DELETE and TRUNCATE. Account erasure removes nothing here: a row holds no person, no case and no content, so nothing in it can be joined to a household. Activated, with a window and an ADR-0017 deletion path, by one reviewed registry change.',
    blockedBy: 'G-DIAG-RET-1 (the Diagnosis & AI per-table retention pass; FD-14 follow-up F-4)',
  }),
  // FIX-DIAG-013 (plan D-21): the label reads about to be sent, deferred (G-DIAG-RET-1)
  Object.freeze({
    id: 'diagnosis-label-read-call',
    owner: '@fixora/domain-diagnosis-ai',
    table: 'diagnosis.label_read_calls',
    classification: 'INTERNAL',
    description:
      'One row per equipment label read, written before the photo is sent (FIX-DIAG-013): the version ids and the most the call can cost in whole micro-US-dollars; no photo, no value read, no person, no property, no free text.',
    status: 'deferred',
    reason:
      'No period is named for the record of what the AI provider cost; the Diagnosis & AI per-table retention pass (G-DIAG-RET-1) decides it together with the provider cost record. Until then every row is kept, never purged automatically, nothing is deleted by a retention job and the schema refuses UPDATE, DELETE and TRUNCATE. Account erasure removes nothing here: a row names no person, no property and no content. Activated, with a window and an ADR-0017 deletion path, by one reviewed registry change.',
    blockedBy: 'G-DIAG-RET-1 (the Diagnosis & AI per-table retention pass; FD-14 follow-up F-4)',
  }),
  // FIX-ECO-001 (plan D-17): every table of the ecosystem schema, deferred (OD-W10-07 B)
  ...(
    [
      [
        'ecosystem-partner',
        'ecosystem.partners',
        'CONFIDENTIAL',
        'Outside companies Fixora connects to: a partner key and a display name; no person, contact or agreement (append only).',
      ],
      [
        'ecosystem-partner-organization',
        'ecosystem.partner_organizations',
        'CONFIDENTIAL',
        'Organization units of one partner: a display name; no person or membership (append only).',
      ],
      [
        'ecosystem-integration',
        'ecosystem.integrations',
        'CONFIDENTIAL',
        'Connections to a partner system: the adapter label and the state; no secret.',
      ],
      [
        'ecosystem-integration-credential-ref',
        'ecosystem.integration_credential_refs',
        'CONFIDENTIAL',
        'References to integration secrets: the name of the Railway variable holding each secret (OD-W10-06 A), never the secret, with its purpose and rotation instants.',
      ],
      [
        'ecosystem-webhook-endpoint',
        'ecosystem.webhook_endpoints',
        'CONFIDENTIAL',
        'Partner https addresses Fixora delivers webhooks to (append only; no credential in the address).',
      ],
      [
        'ecosystem-webhook-delivery',
        'ecosystem.webhook_deliveries',
        'CONFIDENTIAL',
        'Outbound deliveries of an entitled Ecosystem event to a partner endpoint: ids, event type, state, the attempt count and instants; no payload (the partner body is rebuilt from ids, FIX-ECO-004 D-7).',
      ],
      [
        'ecosystem-partner-entitlement',
        'ecosystem.partner_entitlements',
        'CONFIDENTIAL',
        "Grants to a partner of one of Ecosystem's own events: the key, the staff members who granted and revoked it, reason codes and instants.",
      ],
      [
        'ecosystem-external-identifier',
        'ecosystem.external_identifiers',
        'CONFIDENTIAL',
        "A partner system's ids for Ecosystem's own partner and partner-organization records, with source, version and sync time.",
      ],
      [
        'ecosystem-external-catalog-ref',
        'ecosystem.external_catalog_refs',
        'CONFIDENTIAL',
        'References to partner catalogue entries: source, id, version and sync time only, never content (OD-W10-05 A).',
      ],
      [
        'ecosystem-sync-checkpoint',
        'ecosystem.sync_checkpoints',
        'INTERNAL',
        'How far a sync of one integration feed has read: an opaque partner position and the sync time.',
      ],
      // FIX-ECO-004 (plan D-14): the items needing a person (OD-W10-14 A)
      [
        'ecosystem-attention-item',
        'ecosystem.attention_items',
        'INTERNAL',
        'Integration items needing a person (OD-W10-14 A): a delivery that ended FAILED_FINAL or a job finding; closed kinds and reason codes and ids only (append only).',
      ],
    ] as const
  ).map(([id, table, classification, description]) =>
    Object.freeze({
      id,
      owner: '@fixora/domain-ecosystem',
      table,
      classification,
      description,
      status: 'deferred' as const,
      reason:
        'How long partner and integration records are kept, and how erasure reaches them, is the counsel annex OD-W10-07 asks for when a real partner exists (lead-adopted B in founder round 24; FD-14 follow-up F-4). Until then (OD-W10-07 placeholder) every Ecosystem table is a deferred retention class, never purged by a job, deleted only through the ADR-0017 erasure path; the schema refuses DELETE and TRUNCATE. No row names a homeowner or a property (OD-W10-04 A); staff user ids on entitlements are kept anonymous like every audit row (FD-14 statements 2 and 3). Activated, with a window, by one reviewed registry change.',
      blockedBy: 'OD-W10-07 (counsel annex when a real partner exists; FD-14 follow-up F-4)',
    }),
  ),
  Object.freeze({
    id: 'ecosystem-aggregate-operation',
    owner: '@fixora/domain-ecosystem',
    table: 'ecosystem.aggregate_operations',
    classification: 'INTERNAL',
    description:
      'Stored idempotency keys of the Ecosystem commands (ecosystem.aggregate_operations: aggregate, operation id, command name); expire 30 days after recorded_at. Activated by FIX-ECO-002 (plan D-16) as FIX-SUP-004 D-12 and FIX-FUL-004 D-16 read FD-14 statement 8: a domain operation key is a stored idempotency key.',
    status: 'active',
    window: Object.freeze({ days: 30 }),
    source: FD14_STATEMENT_8,
    sourceText: 'stored HTTP idempotency keys 30 days',
    operation: 'ECOSYSTEM_AGGREGATE_OPERATION_RETENTION',
  }),
  // FIX-OPS-001 (D-13): every table of the operations schema, deferred (OD-W8-12, founder round 23)
  operationsRecord(
    'operations-queue',
    'operations.ops_queues',
    'INTERNAL',
    'Operations work queues: one opaque key each (no person, no customer data).',
    'A queue holds no personal data, but every case names its queue, so a queue is kept as long as such a case; its period follows the case period OD-W8-12 asks founder and counsel to name.',
  ),
  operationsRecord(
    'operations-case',
    'operations.ops_cases',
    'CONFIDENTIAL',
    'Human exception cases: the kind, the record of another domain the case is about (by reference), the queue, the state and when it opened.',
    'How long cases are kept is OD-W8-12 (founder with counsel; FD-14 statement 8 covers outbox and dedupe markers, not operations records).',
  ),
  operationsRecord(
    'operations-assignment',
    'operations.ops_assignments',
    'CONFIDENTIAL',
    'Who held a case and when: the staff assignee, who assigned, the start and the end.',
    'Kept with the case it belongs to until OD-W8-12 (founder with counsel) names a period.',
  ),
  operationsRecord(
    'operations-escalation',
    'operations.ops_escalations',
    'CONFIDENTIAL',
    'Escalations of a case: who raised it, the reason code and when (append only).',
    'Kept with the case it belongs to until OD-W8-12 (founder with counsel) names a period.',
  ),
  operationsRecord(
    'operations-internal-note',
    'operations.internal_notes',
    'RESTRICTED',
    'Free-text staff notes on a case (OD-W8-07 option A: staff only, never shown to customers; append only).',
    'How long notes are kept, and whether they go into a privacy export, are counsel questions in the OD-W8-12 annex (founder round 23, OD-W8-07 option A: a deferred retention class, never purged until counsel and the owner name a period). A note may name a person in its text, which no erasure by user id can find.',
  ),
  operationsRecord(
    'operations-manual-action',
    'operations.manual_actions',
    'CONFIDENTIAL',
    "Manual actions on another domain's record through its owning command: the proposal, its reason code, the authorization, the execution and the result (each step written once).",
    "How long manual-action records are kept is OD-W8-12 (founder with counsel); they record staff authority over other domains' records and are kept meanwhile.",
  ),
  operationsRecord(
    'operations-sla',
    'operations.slas',
    'INTERNAL',
    'Service-level targets of a queue (none exists: OD-W8-05 option B, age only; the table refuses every row).',
    'The table holds no row while OD-W8-05 stands; whatever period applies once targets exist is OD-W8-12 (founder with counsel).',
  ),
  operationsRecord(
    'operations-runbook-reference',
    'operations.runbook_references',
    'INTERNAL',
    'References from Operations to runbooks in the repository (docs/runbooks), optionally for one queue.',
    'A runbook reference holds no personal data; its period is named with the other operations records under OD-W8-12 (founder with counsel).',
  ),
  // FIX-OPS-004 Part A1 (plan D-6): the signals a case received (migration 0104)
  operationsRecord(
    'operations-case-signal',
    'operations.ops_case_signals',
    'INTERNAL',
    'The failure signals of other domains a case received: event id, event type, whether it opened or linked the case, and when (append only).',
    'Kept with the case it belongs to until OD-W8-12 (founder with counsel) names a period.',
  ),
  // FIX-OPS-004 Part A2 (plan D-15): the unified timeline projection
  operationsRecord(
    'operations-timeline-entry',
    'operations.timeline_entries',
    'INTERNAL',
    'The unified timeline projection: the events of other domains that name a case subject, by event id, type, producer and time (identifiers only; append only; rebuilt from the outbox if lost).',
    'Kept as long as the case subjects it orders, until OD-W8-12 (founder with counsel) names a period.',
  ),
  // FIX-GROW-001 (plan D-17): every table of the growth schema, deferred (OD-W9-21, founder round 27)
  growthRecord(
    'growth-audience-definition',
    'growth.audience_definitions',
    'INTERNAL',
    'Named audiences: a display name; their segments are separate (append only).',
    'An audience holds no person, but a campaign version names it, so it is kept as long as such a version.',
  ),
  growthRecord(
    'growth-segment',
    'growth.segments',
    'INTERNAL',
    'Criteria of an audience: an allowlisted attribute (OD-W9-07) and the reference it is matched against (append only).',
    'A segment holds no person, but an audience names it, so it is kept as long as its audience.',
  ),
  growthRecord(
    'growth-campaign',
    'growth.campaigns',
    'INTERNAL',
    'Staff-built campaigns: the type (the seasonal maintenance reminder only), a display name and the state; no amount, no content.',
    'A campaign holds no person; it is kept as long as a run or recipient names it.',
  ),
  growthRecord(
    'growth-campaign-version',
    'growth.campaign_versions',
    'INTERNAL',
    'Numbered versions of a campaign and the audience each is for; immutable once a run references them (invariant 4).',
    'A version holds no person; it is kept as long as a run names it, so a past run stays reproducible.',
  ),
  growthRecord(
    'growth-campaign-trigger',
    'growth.campaign_triggers',
    'INTERNAL',
    'What starts a run of a campaign version (staff scheduling only; append only).',
    'A trigger holds no person; it is kept with its version.',
  ),
  growthRecord(
    'growth-eligibility-rule',
    'growth.eligibility_rules',
    'INTERNAL',
    'Eligibility rules of a campaign version, by code (append only).',
    'A rule holds no person; it is kept with its version.',
  ),
  growthRecord(
    'growth-suppression-rule',
    'growth.suppression_rules',
    'INTERNAL',
    'Suppression rules of a campaign version, by code (append only).',
    'A rule holds no person; it is kept with its version.',
  ),
  growthRecord(
    'growth-campaign-run',
    'growth.campaign_runs',
    'INTERNAL',
    'Runs of a campaign version: the date staff picked, the start and the end.',
    'A run holds no person; it is kept as long as a recipient names it.',
  ),
  growthRecord(
    'growth-campaign-recipient',
    'growth.campaign_recipients',
    'CONFIDENTIAL',
    'People a campaign run considered, by Customer & Identity user id and Home Intelligence property id, with their state, the refusal reason (suppression evidence) and the instant of the live consent read; no contact address or consent record.',
    'Suppression evidence must outlive a send for consent proof (OD-W9-21), so counsel names the period in the marketing-and-analytics annex (OD-W9-22). Person-linked: erasure is the FIX-GROW-004 ADR-0017 participant, which relaxes the delete guard by expand migration.',
  ),
  growthRecord(
    'growth-attribution',
    'growth.attributions',
    'CONFIDENTIAL',
    'Derived facts linking a campaign recipient to a later canonical event, by reference (append only; invariant 5).',
    'How long attribution facts are kept is asked in the OD-W9-22 annex (OD-W9-21). Person-linked through the recipient: erasure is the FIX-GROW-004 ADR-0017 participant.',
  ),
  growthRecord(
    'growth-lifecycle-state',
    'growth.lifecycle_states',
    'CONFIDENTIAL',
    'Where one person stands in the lifecycle (OD-W9-26 A: states derivable from registered events, never a score), by Customer & Identity user id.',
    'How long lifecycle states are kept is asked in the OD-W9-22 annex (OD-W9-21). Person-linked: erasure is the FIX-GROW-004 ADR-0017 participant.',
  ),
  Object.freeze({
    id: 'growth-aggregate-operation',
    owner: GROWTH_OWNER,
    table: 'growth.aggregate_operations',
    classification: 'INTERNAL',
    description:
      'Stored idempotency keys of the Growth jobs (growth.aggregate_operations: aggregate, operation id, command name); expire 30 days after recorded_at. Activated by FIX-GROW-004 (D-14) as FIX-SUP-004 D-12 and FIX-FUL-004 D-16 read FD-14 statement 8: a domain operation key is a stored idempotency key.',
    status: 'active',
    window: Object.freeze({ days: 30 }),
    source: FD14_STATEMENT_8,
    sourceText: 'stored HTTP idempotency keys 30 days',
    operation: 'GROWTH_AGGREGATE_OPERATION_RETENTION',
  }),
  // FIX-GROW-004 (plan D-14): the erasure tombstones, deferred like Engagement's
  growthRecord(
    'growth-erasure-intent',
    'growth.erasure_intents',
    'CONFIDENTIAL',
    "Tombstones of a user's account erasure as Growth follows it (ADR-0017; FIX-GROW-004 D-7): the user reference, the account intent followed, the phase and its instants.",
    "A tombstone is the record that the person's growth records were erased; it is kept, like Customer & Identity's deletion intents and Engagement's tombstones, and how long is asked in the OD-W9-22 annex.",
  ),
  // FIX-INT-001 (plan D-15): every table of the intelligence schema, deferred (OD-W9-21, founder round 27)
  intelligenceRecord(
    'intelligence-event-projection',
    'intelligence.event_projections',
    'INTERNAL',
    'Projections of canonical events: a key, the state and the newest source event applied, by reference.',
    'A projection holds no person; it is kept as long as a fact or metric value names it.',
  ),
  intelligenceRecord(
    'intelligence-analytics-fact',
    'intelligence.analytics_facts',
    'CONFIDENTIAL',
    'Derived facts: a type, the source canonical event by reference, when it occurred and the market or service region. Pseudonymous: no person column, but the source event names a person in its producer records.',
    'How long facts are kept is asked in the OD-W9-22 annex (OD-W9-21). Pseudonymous, so person-linked for erasure (FIX-INT-001 review M-1): a rebuild of its projection deletes and re-derives it (invariant 6), and the FIX-INT-004 erasure and withdrawal paths (the ADR-0017 hard-delete pass; CONSENT_WITHDRAWN) delete it by source event through deleteBySourceEvents, for the events the evaluation records and links of the person named.',
  ),
  intelligenceRecord(
    'intelligence-metric-definition',
    'intelligence.metric_definitions',
    'INTERNAL',
    'Numbered versions of a metric: its key and value kind; no target, band, colour or threshold (OD-W9-13 A; append only).',
    'A definition holds no person; it is kept as long as a value names it, so a past value stays interpretable (invariant 3).',
  ),
  intelligenceRecord(
    'intelligence-metric-value',
    'intelligence.metric_values',
    'INTERNAL',
    'Metric values: a count or ratio of counts for one definition version, period and market or service region.',
    'A value holds no person (a de-identified count); a rebuild of its projection deletes and recomputes it, and nothing else deletes it.',
  ),
  intelligenceRecord(
    'intelligence-metric-value-source',
    'intelligence.metric_value_sources',
    'CONFIDENTIAL',
    'The canonical events a metric value counted, by reference (invariant 2). Pseudonymous: each event names a person in its producer records.',
    'How long sources are kept is asked in the OD-W9-22 annex (OD-W9-21). Pseudonymous, so person-linked for erasure (FIX-INT-001 review M-1): deleted with its value, or by source event by the FIX-INT-004 erasure and withdrawal paths (the ADR-0017 hard-delete pass; CONSENT_WITHDRAWN) through deleteBySourceEvents, which keep the value as a de-identified count.',
  ),
  intelligenceRecord(
    'intelligence-experiment',
    'intelligence.experiments',
    'INTERNAL',
    'Numbered versions of an experiment and their state; none can be RUNNING while OD-W9-11 A stands.',
    'An experiment holds no person; it is kept as long as an assignment names it.',
  ),
  intelligenceRecord(
    'intelligence-experiment-assignment',
    'intelligence.experiment_assignments',
    'CONFIDENTIAL',
    'The variant one person was assigned in one experiment version, by Customer & Identity user id (none exists while OD-W9-11 A stands).',
    'How long assignments are kept is asked in the OD-W9-22 annex (OD-W9-21). Person-linked: the FIX-INT-004 erasure pass (ADR-0017 phase 3, exposed and not scheduled until the runbook gate) deletes the assignments of an erased person.',
  ),
  intelligenceRecord(
    'intelligence-model-evaluation',
    'intelligence.model_evaluations',
    'CONFIDENTIAL',
    'AI predictions of consenting homeowners compared stage by stage with the human review, the technician finding and the final outcome: codes, a confidence and event references only (OD-W9-14).',
    'How long evaluation records are kept is asked in the OD-W9-22 annex (OD-W9-21). Person-linked: until counsel answers OD-W9-14, a withdrawal of the AI training and evaluation consent deletes the person, and so does erasure; the FIX-INT-004 withdrawal consumer (CONSENT_WITHDRAWN) deletes them at once and its erasure pass (ADR-0017 phase 3) deletes them for a cleared tombstone past its window.',
  ),
  Object.freeze({
    id: 'intelligence-aggregate-operation',
    owner: INTELLIGENCE_OWNER,
    table: 'intelligence.aggregate_operations',
    classification: 'INTERNAL',
    description:
      'Stored idempotency keys of the Intelligence commands (intelligence.aggregate_operations: aggregate, operation id, command name).',
    status: 'deferred',
    reason:
      'FD-14 statement 8 decides the window (a domain operation key is a stored idempotency key: 30 days after recorded_at, as FIX-SUP-004 D-12 and FIX-FUL-004 D-16 read it), but the class stays dark because no expiry operation exists yet: it is activated with { days: 30 }, its operation exported by the domain and bound in apps/worker/src/retention.ts, by one reviewed registry change.',
    blockedBy:
      'The first Intelligence command that writes an operation key, with its expiry operation and worker binding (FIX-INT-004 plan D-14: none does yet; every write of FIX-INT-002 and FIX-INT-004 is idempotent by its own key, so the table is empty)',
  }),
  // FIX-INT-004 (plan D-14): the evaluation links and the erasure tombstones, deferred
  intelligenceRecord(
    'intelligence-evaluation-link',
    'intelligence.evaluation_links',
    'CONFIDENTIAL',
    'For a person who granted the AI training and evaluation consent: the diagnostic case they created and the service request and work order that followed it, by reference, with the source event and the instant of the live consent read (OD-W9-14; FIX-INT-004 D-8, D-9).',
    'How long links are kept is asked in the OD-W9-22 annex (OD-W9-21). Person-linked: written only after a granted live consent read; the withdrawal consumer (CONSENT_WITHDRAWN) deletes them at once and the erasure pass (ADR-0017 phase 3) deletes them for a cleared tombstone past its window.',
  ),
  intelligenceRecord(
    'intelligence-erasure-intent',
    'intelligence.erasure_intents',
    'CONFIDENTIAL',
    "Tombstones of a user's account erasure as Intelligence follows it (ADR-0017; FIX-INT-004 D-13): the user reference, the account intent followed, the phase and its instants.",
    "A tombstone is the record that the person's intelligence records were erased; it is kept, like Customer & Identity's deletion intents and Engagement's tombstones, and how long is asked in the OD-W9-22 annex.",
  ),
  // G-SUP-DEL-1 (found 2026-11-29): every other table of the supply schema, deferred (OD-W3-09
  // for the documents, OD-SUP-RET-01 for the rest); the key class above is active (FIX-SUP-004 D-12)
  supplyRecord(
    'supply-trade',
    'supply.trades',
    'INTERNAL',
    'Trade reference codes (no person, no customer data).',
    'How long this record is kept, and what an account deletion does to it, is OD-SUP-RET-01 (founder with counsel); OD-W3-09 covers the credential documents, and the Wave 2 register also lists deletion rules for technicians (they are users too) under it, so counsel answers the two together. The schema refuses DELETE and TRUNCATE (migration 0090: retirement is the only remedy).',
    SUPPLY_RECORD_BLOCKER,
  ),
  supplyRecord(
    'supply-skill',
    'supply.skills',
    'INTERNAL',
    'Skill reference codes of a trade (no person, no customer data).',
    'How long this record is kept, and what an account deletion does to it, is OD-SUP-RET-01 (founder with counsel); OD-W3-09 covers the credential documents, and the Wave 2 register also lists deletion rules for technicians (they are users too) under it, so counsel answers the two together. The schema refuses DELETE and TRUNCATE (migration 0090: retirement is the only remedy).',
    SUPPLY_RECORD_BLOCKER,
  ),
  supplyRecord(
    'supply-contractor',
    'supply.contractors',
    'CONFIDENTIAL',
    'Contractor organizations: the business legal name and the version.',
    'How long this record is kept, and what an account deletion does to it, is OD-SUP-RET-01 (founder with counsel); OD-W3-09 covers the credential documents, and the Wave 2 register also lists deletion rules for technicians (they are users too) under it, so counsel answers the two together. No trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist) and no command deletes a row.',
    SUPPLY_RECORD_BLOCKER,
  ),
  supplyRecord(
    'supply-technician',
    'supply.technicians',
    'CONFIDENTIAL',
    'Technicians of a contractor: the Customer & Identity user id by reference, the onboarding state and when it changed.',
    'How long this record is kept, and what an account deletion does to it, is OD-SUP-RET-01 (founder with counsel); OD-W3-09 covers the credential documents, and the Wave 2 register also lists deletion rules for technicians (they are users too) under it, so counsel answers the two together. No trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist) and no command deletes a row.',
    SUPPLY_RECORD_BLOCKER,
  ),
  supplyRecord(
    'supply-service-profile',
    'supply.service_profiles',
    'CONFIDENTIAL',
    "A technician's service profile: who approved it and when.",
    'How long this record is kept, and what an account deletion does to it, is OD-SUP-RET-01 (founder with counsel); OD-W3-09 covers the credential documents, and the Wave 2 register also lists deletion rules for technicians (they are users too) under it, so counsel answers the two together. No trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist) and no command deletes a row.',
    SUPPLY_RECORD_BLOCKER,
  ),
  supplyRecord(
    'supply-technician-skill',
    'supply.technician_skills',
    'CONFIDENTIAL',
    'The skills a technician holds (technician and skill ids).',
    "How long this record is kept, and what an account deletion does to it, is OD-SUP-RET-01 (founder with counsel); OD-W3-09 covers the credential documents, and the Wave 2 register also lists deletion rules for technicians (they are users too) under it, so counsel answers the two together. No command deletes a row except the domain's own replacement of a technician's set, which deletes the previous rows when the set is revised; no trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist).",
    SUPPLY_RECORD_BLOCKER,
  ),
  supplyRecord(
    'supply-equipment-expertise',
    'supply.equipment_expertise',
    'CONFIDENTIAL',
    "A technician's equipment expertise codes.",
    "How long this record is kept, and what an account deletion does to it, is OD-SUP-RET-01 (founder with counsel); OD-W3-09 covers the credential documents, and the Wave 2 register also lists deletion rules for technicians (they are users too) under it, so counsel answers the two together. No command deletes a row except the domain's own replacement of a technician's set, which deletes the previous rows when the set is revised; no trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist).",
    SUPPLY_RECORD_BLOCKER,
  ),
  supplyRecord(
    'supply-job-preference',
    'supply.job_preferences',
    'CONFIDENTIAL',
    "A technician's job preference codes.",
    "How long this record is kept, and what an account deletion does to it, is OD-SUP-RET-01 (founder with counsel); OD-W3-09 covers the credential documents, and the Wave 2 register also lists deletion rules for technicians (they are users too) under it, so counsel answers the two together. No command deletes a row except the domain's own replacement of a technician's set, which deletes the previous rows when the set is revised; no trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist).",
    SUPPLY_RECORD_BLOCKER,
  ),
  supplyRecord(
    'supply-minimum-ticket',
    'supply.minimum_tickets',
    'CONFIDENTIAL',
    'That a technician has a minimum ticket for a trade (no amount: OD-SUP-001-01).',
    "How long this record is kept, and what an account deletion does to it, is OD-SUP-RET-01 (founder with counsel); OD-W3-09 covers the credential documents, and the Wave 2 register also lists deletion rules for technicians (they are users too) under it, so counsel answers the two together. No command deletes a row except the domain's own replacement of a technician's set, which deletes the previous rows when the set is revised; no trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist).",
    SUPPLY_RECORD_BLOCKER,
  ),
  supplyRecord(
    'supply-availability',
    'supply.availability',
    'CONFIDENTIAL',
    "A technician's availability windows (supply intent only; no assignment).",
    "How long this record is kept, and what an account deletion does to it, is OD-SUP-RET-01 (founder with counsel); OD-W3-09 covers the credential documents, and the Wave 2 register also lists deletion rules for technicians (they are users too) under it, so counsel answers the two together. No command deletes a row except the domain's own replacement of a technician's set, which deletes the previous rows when the set is revised; no trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist).",
    SUPPLY_RECORD_BLOCKER,
  ),
  supplyRecord(
    'supply-background-check',
    'supply.background_checks',
    'RESTRICTED',
    'Recorded background-check results: provider key and reference, outcome code and time; no report body.',
    "How long licence, insurance and background-check records are kept, during a technician's engagement and after they leave, is OD-W3-09 (founder with counsel). The schema refuses UPDATE; no trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist) and no command deletes a row.",
    SUPPLY_DOCUMENT_BLOCKER,
  ),
  supplyRecord(
    'supply-training-record',
    'supply.training_records',
    'RESTRICTED',
    "A technician's completed training: the code, when, and who recorded it.",
    'How long this record is kept, and what an account deletion does to it, is OD-SUP-RET-01 (founder with counsel); OD-W3-09 covers the credential documents, and the Wave 2 register also lists deletion rules for technicians (they are users too) under it, so counsel answers the two together. The schema refuses UPDATE; no trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist) and no command deletes a row.',
    SUPPLY_RECORD_BLOCKER,
  ),
  supplyRecord(
    'supply-service-zone',
    'supply.service_zones',
    'CONFIDENTIAL',
    'Service zones of a contractor or one of its technicians: trade, service region and ZIP code.',
    "How long this record is kept, and what an account deletion does to it, is OD-SUP-RET-01 (founder with counsel); OD-W3-09 covers the credential documents, and the Wave 2 register also lists deletion rules for technicians (they are users too) under it, so counsel answers the two together. No command deletes a row except the domain's own replacement of a contractor's or technician's zone set, which deletes the previous rows when the set is revised; no trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist).",
    SUPPLY_RECORD_BLOCKER,
  ),
  supplyRecord(
    'supply-credential',
    'supply.credentials',
    'RESTRICTED',
    'Credentials of a contractor or a technician (licence, insurance or other): the code, the state, who decided it and the expiry.',
    "How long licence, insurance and background-check records are kept, during a technician's engagement and after they leave, is OD-W3-09 (founder with counsel). Credentials of kind OTHER sit here too: the OD-W3-09 title is credential and insurance documents, although counsel annex A-4 names only licence documents, insurance certificates and background-check outcomes. The schema guards updates; no trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist) and no command deletes a row.",
    SUPPLY_DOCUMENT_BLOCKER,
  ),
  supplyRecord(
    'supply-license',
    'supply.licenses',
    'RESTRICTED',
    'Licence detail of a credential: the issuing authority, the licence number (never logged) and the trade.',
    "How long licence, insurance and background-check records are kept, during a technician's engagement and after they leave, is OD-W3-09 (founder with counsel). No trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist) and no command deletes a row.",
    SUPPLY_DOCUMENT_BLOCKER,
  ),
  supplyRecord(
    'supply-insurance-policy',
    'supply.insurance_policies',
    'RESTRICTED',
    'Insurance detail of a contractor credential: the carrier, the policy number (never logged) and the effective date.',
    "How long licence, insurance and background-check records are kept, during a technician's engagement and after they leave, is OD-W3-09 (founder with counsel). No trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist) and no command deletes a row.",
    SUPPLY_DOCUMENT_BLOCKER,
  ),
  supplyRecord(
    'supply-evidence-object',
    'supply.evidence_objects',
    'RESTRICTED',
    'Metadata of a private credential object in R2 (Data Architecture section 17; retention_policy SUPPLY_RETENTION_UNDECIDED); never the bytes.',
    "How long licence, insurance and background-check records are kept, during a technician's engagement and after they leave, is OD-W3-09 (founder with counsel). The schema guards inserts and updates (a deleted object does not return); no trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist) and no command deletes a row.",
    SUPPLY_DOCUMENT_BLOCKER,
  ),
  supplyRecord(
    'supply-manual-confirmation',
    'supply.manual_confirmations',
    'CONFIDENTIAL',
    'Recorded manual confirmations of an onboarding step by a Fixora person: actor, reason code and time.',
    'How long this record is kept, and what an account deletion does to it, is OD-SUP-RET-01 (founder with counsel); OD-W3-09 covers the credential documents, and the Wave 2 register also lists deletion rules for technicians (they are users too) under it, so counsel answers the two together. The schema refuses UPDATE; no trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist) and no command deletes a row.',
    SUPPLY_RECORD_BLOCKER,
  ),
  supplyRecord(
    'supply-eligibility-recalculation-request',
    'supply.eligibility_recalculation_requests',
    'INTERNAL',
    'Requests to recalculate eligibility, one per consumed event (the event id, pending or done).',
    'How long this record is kept, and what an account deletion does to it, is OD-SUP-RET-01 (founder with counsel); OD-W3-09 covers the credential documents, and the Wave 2 register also lists deletion rules for technicians (they are users too) under it, so counsel answers the two together. No trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist) and no command deletes a row.',
    SUPPLY_RECORD_BLOCKER,
  ),
  supplyRecord(
    'supply-eligibility-decision',
    'supply.eligibility_decisions',
    'CONFIDENTIAL',
    'Eligibility evaluations that differ from the previous one: decision, closed reason codes, policy name and version, time.',
    'How long this record is kept, and what an account deletion does to it, is OD-SUP-RET-01 (founder with counsel); OD-W3-09 covers the credential documents, and the Wave 2 register also lists deletion rules for technicians (they are users too) under it, so counsel answers the two together. The schema refuses UPDATE; no trigger refuses DELETE (an in-schema foreign key may still refuse deleting a parent while child rows exist) and no command deletes a row.',
    SUPPLY_RECORD_BLOCKER,
  ),
  supplyRecord(
    'supply-contractor-agreement-acceptance',
    'supply.contractor_agreement_acceptances',
    'CONFIDENTIAL',
    'A contractor administrator accepted a labelled version of the contractor agreement: actor, version label and time.',
    'How long this record is kept, and what an account deletion does to it, is OD-SUP-RET-01 (founder with counsel); OD-W3-09 covers the credential documents, and the Wave 2 register also lists deletion rules for technicians (they are users too) under it, so counsel answers the two together. The schema refuses UPDATE, DELETE and TRUNCATE (migration 0038: a consent record).',
    SUPPLY_RECORD_BLOCKER,
  ),
  // G-FUL-DEL-1 (registered 2026-11-29): every other fulfillment table, deferred (OD-FUL-RET-01)
  fulfillmentRecord(
    'fulfillment-service-request',
    'fulfillment.service_requests',
    'CONFIDENTIAL',
    "A homeowner's service request: area-level fields only, the address stays in Home Intelligence (OD-W4-09).",
    FULFILLMENT_ROOT_REASON,
  ),
  fulfillmentRecord(
    'fulfillment-request-availability-window',
    'fulfillment.request_availability_windows',
    'CONFIDENTIAL',
    'The windows in which the homeowner is available for a request (append only).',
    FULFILLMENT_APPEND_ONLY_REASON,
  ),
  fulfillmentRecord(
    'fulfillment-match-candidate',
    'fulfillment.match_candidates',
    'INTERNAL',
    'Admissions of a technician to a request under a stored eligibility result.',
    FULFILLMENT_ROOT_REASON,
  ),
  fulfillmentRecord(
    'fulfillment-job-offer',
    'fulfillment.job_offers',
    'INTERNAL',
    'Offers of one request to one admitted technician, bound to that admission.',
    FULFILLMENT_ROOT_REASON,
  ),
  fulfillmentRecord(
    'fulfillment-decision',
    'fulfillment.fulfillment_decisions',
    'CONFIDENTIAL',
    'Versioned policy decisions of a request (append only).',
    FULFILLMENT_APPEND_ONLY_REASON,
  ),
  fulfillmentRecord(
    'fulfillment-assignment',
    'fulfillment.assignments',
    'INTERNAL',
    'The technician assigned to a request, one active row per request, and why an assignment ended.',
    FULFILLMENT_ROOT_REASON,
  ),
  fulfillmentRecord(
    'fulfillment-dispatch-attempt',
    'fulfillment.dispatch_attempts',
    'INTERNAL',
    'Dispatch attempts of a request (append only). Each names who acted: staff, the matching program, or the customer who answered a question in the app.',
    FULFILLMENT_APPEND_ONLY_REASON,
  ),
  fulfillmentRecord(
    'fulfillment-appointment',
    'fulfillment.appointments',
    'CONFIDENTIAL',
    'When the assigned technician is expected at the customer.',
    FULFILLMENT_ROOT_REASON,
  ),
  fulfillmentRecord(
    'fulfillment-appointment-reschedule',
    'fulfillment.appointment_reschedules',
    'CONFIDENTIAL',
    'Which side retired an appointment for a replacement (append only).',
    FULFILLMENT_APPEND_ONLY_REASON,
  ),
  fulfillmentRecord(
    'fulfillment-eta-record',
    'fulfillment.eta_records',
    'CONFIDENTIAL',
    'Expected arrival times of an appointment.',
    'No ETA is computed or shown (OD-W4-06 option A for the alpha, founder round 31) and nothing writes this table; how long an ETA would be kept is OD-FUL-RET-01 (founder with counsel), to be decided again with OD-W4-06 before the invited beta. The schema refuses UPDATE on this table; it does not refuse DELETE or TRUNCATE.',
    `OD-W4-06 (option A for the alpha, founder round 31: nothing is written) and ${FULFILLMENT_RECORD_BLOCKER}`,
  ),
  fulfillmentRecord(
    'fulfillment-technician-operational-location',
    'fulfillment.technician_operational_locations',
    'RESTRICTED',
    "A technician's operational position: an ephemeral projection, one current row per technician, never logged and never identity truth.",
    "No location is captured (OD-W4-05 option A for the alpha, founder round 31): the write refuses and nothing writes this table, and no job calls the repository's expired-position delete. How long a position would be kept is OD-W4-05 with OD-FUL-RET-01 (founder with counsel), to be decided again before the invited beta. The schema refuses no change on this table.",
    `OD-W4-05 (option A for the alpha, founder round 31: nothing is written) and ${FULFILLMENT_RECORD_BLOCKER}`,
  ),
] satisfies readonly RetentionClass[]);

/** The active classes of a registry, in run order. */
export function activeRetentionClasses(
  registry: RetentionRegistry = RETENTION_CLASSES,
): readonly ActiveRetentionClass[] {
  return Object.freeze(
    registry.filter((entry): entry is ActiveRetentionClass => entry.status === 'active'),
  );
}

/**
 * The active class with this id; a `TypeError` when the registry holds no such active class. The
 * owner packages read their window through it, so the window exists only in the registry.
 */
export function activeRetentionClass(
  id: string,
  registry: RetentionRegistry = RETENTION_CLASSES,
): ActiveRetentionClass {
  const entry = registry.find((candidate) => candidate.id === id);
  if (entry?.status !== 'active') {
    throw new TypeError(`activeRetentionClass: the registry holds no active class ${id}`);
  }
  return entry;
}
