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
    description: 'Receipt markers of verified webhook deliveries (operation webhook:*).',
    status: 'deferred',
    reason:
      "FD-14 keeps a marker 30 days only provided the provider's redelivery horizon is shorter; no webhook provider is selected, so no horizon is known and markers keep a null expires_at.",
    blockedBy: 'the requirement that binds the first webhook provider (FD-11 open)',
  }),
  Object.freeze({
    id: 'identity-privacy-export',
    owner: '@fixora/domain-customer-identity',
    table: 'identity.export_requests',
    classification: 'RESTRICTED',
    description:
      'Finished privacy-export bundles (FIX-ID-006 Part C): a READY request whose ready_at is past the window becomes EXPIRED; the cleanup pass then deletes the private bundle and section objects. The row keeps ids, states and instants only.',
    status: 'deferred',
    reason:
      'Founder round 15 (OD-ID-006-02) decided the window: the generated export bundle is deleted 7 days after it is ready, so the window is { days: 7 } and the operation is PRIVACY_EXPORT_RETENTION. The class stays dark because no export can exist until the owner-cued composition of the export storage (runbook account-erasure.md): it is activated by one reviewed registry change with the window and source, its binding in apps/worker/src/retention.ts, and that composition.',
    blockedBy:
      'the owner-cued composition of the privacy export storage and jobs (founder round 15 sets the 7-day window)',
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
