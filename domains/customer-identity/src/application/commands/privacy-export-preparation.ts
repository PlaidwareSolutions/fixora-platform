import { randomUUID } from 'node:crypto';

import type { ProviderCallContext } from '@fixora/platform-adapters';
import type { Database, Transaction } from '@fixora/platform-database';
import {
  SYSTEM_ACTORS,
  type SystemActorRegistry,
  actorViolation,
  systemActorId,
} from '@fixora/platform-events';
import { describeError } from '@fixora/platform-observability';
import type { OutboxEventInput } from '@fixora/platform-outbox';
import {
  MAX_RETENTION_BATCH_SIZE,
  RETENTION_EXPIRY_ACTOR_KEY,
  type RetentionExpireInput,
  type RetentionOperation,
  type RetentionOverdueInput,
} from '@fixora/platform-retention';
import type { PrivacyExportStorage } from '@fixora/platform-storage';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';
import { isRecord } from '@fixora/shared-types';

import { PRIVACY_EXPORT_READY } from '../../contracts/events.js';
import { applicationRepository } from '../../infrastructure/repositories/application-repository.js';
import { consentLedgerRepository } from '../../infrastructure/repositories/consent-ledger-repository.js';
import { deletionRequestRepository } from '../../infrastructure/repositories/deletion-request-repository.js';
import {
  type ExportRequest,
  type ExportSectionState,
  exportRequestRepository,
} from '../../infrastructure/repositories/export-request-repository.js';
import { buildZip } from '../../domain/value-objects/zip-archive.js';
import { type CommandRuntime, audit } from './command-support.js';

/**
 * The preparation, expiry and cleanup of the privacy export (FIX-ID-006 Part C; plan C2 to C4, C7;
 * founder round 15). Three pieces, all unscheduled by any production composition (owner-cued):
 *
 * - `createPrivacyExportPreparationJob` (job `PrivacyExportPreparation`, actor
 *   `customer-identity.privacy-export-assembly`): for each open request it writes Identity's own
 *   section, checks that the other contributing domains' section objects exist, and only when every
 *   section is present reads them, builds the one zip (the sections plus `index.json`), writes the
 *   bundle, marks the request `READY` and publishes `PRIVACY_EXPORT_READY`. An export is COMPLETE or
 *   FAILED: a request older than `failAfterMs` (a setting with no default in code) that still lacks a
 *   section becomes `FAILED`; no partial bundle is ever written.
 * No storage call runs inside a transaction (G-PROD-004-1): a store that never answers holds no
 * connection and no row. Each request takes three steps: a short transaction locks the request, moves
 * it to `PREPARING` and reads Identity's own section; the storage calls run with nothing held, each
 * bounded by its own timeout and by the run (a stop or the `runBoundMs` bound); a second short
 * transaction locks the owner and the request again and marks it only if it is still `PREPARING` and its
 * owner is not erased. A stored file is never overwritten, so a second run, or one after a stop between any two
 * steps, meets the files that are there; the request row decides which run marks it. A run refused at the
 * last step because the request was closed removes the files itself; if that fails, the cleanup pass does.
 * - `PRIVACY_EXPORT_RETENTION` (the retention class `identity-privacy-export`, 7 days, founder round 15
 *   OD-ID-006-02): marks READY requests past the window `EXPIRED`.
 * - `runExportObjectCleanupPass` (actor `customer-identity.export-cleanup`): deletes the section and
 *   bundle objects of an EXPIRED or FAILED request through the store's confirmed `delete`, then records
 *   `objects_deleted_at`. The export is a derived copy of data the domains keep, so it needs no veto.
 */

/**
 * The contributing domains other than Identity, and the file each writes (`<domain>.json`). Since
 * FIX-ENG-004 (OD-ENG-001-02 option A, lead-adopted) Engagement writes its section too, in the same
 * change as its `engagement.privacy-export` consumer: without it every export would fail.
 */
export const EXPORT_SECTION_DOMAINS = Object.freeze([
  'home-intelligence',
  'diagnosis-ai',
  'engagement',
  // FIX-PROD-005 plan section 17: requests, jobs and the person's own problem reports
  'marketplace-fulfillment',
  'service-execution',
] as const);
export const IDENTITY_SECTION = 'customer-identity';
export const EXPORT_FORMAT = 'fixora-privacy-export';
export const EXPORT_FORMAT_VERSION = 1;

/** The files this version writes for an export: the bundle and each section. */
const exportObjectNames = (): readonly string[] => [
  'bundle.zip',
  `${IDENTITY_SECTION}.json`,
  ...EXPORT_SECTION_DOMAINS.map((domain) => `${domain}.json`),
];

export const PRIVACY_EXPORT_JOB_NAME = 'privacy-export-preparation';
export const PRIVACY_EXPORT_ASSEMBLY_ACTOR_KEY = 'customer-identity.privacy-export-assembly';
export const PRIVACY_EXPORT_CLEANUP_ACTOR_KEY = 'customer-identity.export-cleanup';
export const PRIVACY_EXPORT_BATCH = 20;
/**
 * How long after its objects were deleted the cleanup pass keeps re-visiting a request (HIGH review): a late
 * section write (a consumer redelivered after the cleanup) is caught and removed; `remove` is idempotent.
 * Thirty days is the consumer redelivery horizon of the platform (the consumer-marker retention of FD-14
 * statement 8), so no delivery can arrive later; an R2 lifecycle rule on `exports/privacy/` is the
 * infrastructure backstop (runbook).
 */
export const EXPORT_CLEANUP_RESWEEP_MS = 30 * 24 * 3_600_000;

const encode = (value: unknown): Uint8Array =>
  new TextEncoder().encode(JSON.stringify(value, null, 2));
const JSON_TYPE = 'application/json';
const isDate = (value: unknown): value is Date =>
  value instanceof Date && Number.isFinite(value.getTime());

/**
 * Identity's own section (plan C10): the requester's account facts, consent and terms history, their
 * own household references (household id and role: no other member, no name), the states of their
 * own deletion and export requests and (FIX-ID-008) their own contact addresses. Ids, states, instants
 * and the requester's own addresses only.
 */
export async function buildIdentitySection(
  runtime: CommandRuntime,
  tx: Transaction,
  userId: string,
): Promise<Uint8Array> {
  const account = await runtime.store.loadAccount(tx, userId);
  if (account === undefined) throw new TypeError('the export user does not exist');
  const consents = await consentLedgerRepository.listConsents(tx, userId);
  const terms = await consentLedgerRepository.listTermsAcceptances(tx, userId);
  const memberships = await applicationRepository.listActiveMemberships(tx, userId);
  const deletions = await deletionRequestRepository.listForUser(tx, userId);
  const exports = await exportRequestRepository.listForUser(tx, userId);
  // the requester's own account records (HIGH review): profile fields, communication preferences and
  // provider identity references; shared household records are NOT included (founder round 15 reading)
  const own = await exportRequestRepository.readSubjectRecords(tx, userId);
  return encode({
    section: IDENTITY_SECTION,
    user: {
      user_id: userId,
      account_status: account.user.status,
      created_at: account.user.createdAt.toISOString(),
      status_changed_at: account.user.statusChangedAt.toISOString(),
    },
    consents: consents.map((record) => ({
      consent_type: record.consentType,
      scope: record.scope,
      status: record.status,
      policy_or_terms_version: record.policyOrTermsVersion,
      effective_at: record.effectiveAt.toISOString(),
      recorded_at: record.recordedAt.toISOString(),
    })),
    terms_acceptances: terms.map((record) => ({
      document_type: record.documentType,
      terms_version: record.termsVersion,
      accepted_at: record.acceptedAt.toISOString(),
    })),
    profile:
      own.profile === null
        ? null
        : {
            created_at: own.profile.created_at.toISOString(),
            updated_at: own.profile.updated_at.toISOString(),
          },
    communication_preferences: own.preferences.map((preference) => ({
      channel: preference.channel,
      topic: preference.topic,
      enabled: preference.enabled,
      updated_at: preference.updated_at.toISOString(),
    })),
    // FIX-ID-008 (plan D-9): the person's own contact addresses, the address included
    contact_addresses: own.contactAddresses.map((contact) => ({
      channel: contact.channel,
      address: contact.address,
      state: contact.state,
      verified_at: contact.verified_at === null ? null : contact.verified_at.toISOString(),
      updated_at: contact.updated_at.toISOString(),
    })),
    auth_identity_references: own.references.map((reference) => ({
      reference_id: reference.id,
      provider: reference.provider,
      subject: reference.subject,
      created_at: reference.created_at.toISOString(),
    })),
    households: memberships.map((membership) => ({
      household_id: membership.householdId,
      household_role: membership.householdRole,
    })),
    deletion_requests: deletions.map((request) => ({
      state: request.state === 'HELD' ? 'DUE' : request.state,
      requested_at: request.requestedAt.toISOString(),
    })),
    export_requests: exports.map((request) => ({
      state: request.state,
      requested_at: request.requestedAt.toISOString(),
    })),
  });
}

export interface PrivacyExportSettings {
  readonly intervalMs: number;
  readonly runBoundMs: number;
}

export interface PrivacyExportPreparationDeps {
  readonly runtime: CommandRuntime;
  readonly database: Pick<Database, 'transaction'>;
  readonly settings: PrivacyExportSettings;
}

function actorOf(
  runtime: CommandRuntime,
  key: string,
): { readonly type: 'system'; readonly id: string } {
  const registry = runtime.systemActors?.registry ?? SYSTEM_ACTORS;
  return Object.freeze({ type: 'system' as const, id: systemActorId(key, registry) });
}

const readyEvent = (actor: SystemActor, request: ExportRequest, readyAt: Date): OutboxEventInput =>
  Object.freeze({
    event_type: PRIVACY_EXPORT_READY.eventType,
    event_version: PRIVACY_EXPORT_READY.version,
    producer: 'customer-identity',
    aggregate_type: 'ExportRequest',
    aggregate_id: request.id,
    occurred_at: readyAt,
    actor_type: actor.type,
    actor_id: actor.id,
    market_id: null,
    causation_id: null,
    payload: Object.freeze({
      export_id: request.id,
      user_id: request.userId,
      ready_at: readyAt.toISOString(),
    }),
  });

type Outcome = 'ready' | 'waiting' | 'failed' | 'skipped';

/** One storage call: bounded by the storage timeout and, inside a run, by the run's own stop. */
function contextOf(runtime: CommandRuntime, stop?: AbortSignal): ProviderCallContext {
  const timeout = AbortSignal.timeout(runtime.privacyExport?.storageTimeoutMs ?? 30_000);
  return {
    correlationId: randomUUID(),
    cancellation: stop === undefined ? timeout : AbortSignal.any([timeout, stop]),
  };
}

interface SystemActor {
  readonly type: 'system';
  readonly id: string;
}

const isOpen = (request: ExportRequest): boolean =>
  request.state === 'REQUESTED' || request.state === 'PREPARING';

/**
 * Removes every file stored for the export. Never call it inside a transaction. The names this version
 * knows go first; then the store is asked what is left, because an older or a newer version may have
 * written a section this one does not know (FIX-PROD-005 plan section 17). It ends only when the store
 * says nothing is left; anything else is an error, and the files wait for the next cleanup pass.
 */
async function removeObjects(
  runtime: CommandRuntime,
  storage: PrivacyExportStorage,
  exportId: string,
  stop?: AbortSignal,
): Promise<void> {
  for (const name of exportObjectNames()) {
    await storage.remove(exportId, name, contextOf(runtime, stop));
  }
  const unknown = await storage.names(exportId, contextOf(runtime, stop));
  if (unknown.length === 0) return;
  for (const name of unknown) await storage.remove(exportId, name, contextOf(runtime, stop));
  if ((await storage.names(exportId, contextOf(runtime, stop))).length > 0) {
    throw new TypeError('files of the export are still stored');
  }
}

/** Whether the export's owner is erased (or gone): erasure dominates export (security review). */
async function ownerErased(
  runtime: CommandRuntime,
  tx: Transaction,
  request: ExportRequest,
): Promise<boolean> {
  const owner = await runtime.store.loadAccount(tx, request.userId);
  return owner?.user.erasedAt !== null;
}

async function failRequest(
  runtime: CommandRuntime,
  tx: Transaction,
  actor: SystemActor,
  request: ExportRequest,
  detail: { readonly cause: string } | { readonly missing_sections: readonly string[] },
): Promise<void> {
  const failed = await exportRequestRepository.markFailed(tx, {
    id: request.id,
    failedAt: runtime.clock(),
  });
  if (failed === undefined) throw new TypeError('the export request cannot be failed');
  await audit(runtime, tx, {
    actor,
    action: 'identity.export.failed',
    resource: { type: 'export_request', id: failed.id },
    before: { state: request.state },
    after: { state: 'FAILED', ...detail },
  });
}

type Begun =
  | { readonly step: 'skipped' }
  | { readonly step: 'erased' }
  | { readonly step: 'build'; readonly request: ExportRequest; readonly section: Uint8Array };

/** Step 1, one short transaction: the request is `PREPARING` and Identity's own section is read. */
function begin(
  { runtime, database }: PrivacyExportPreparationDeps,
  actor: SystemActor,
  exportId: string,
): Promise<Begun> {
  return database.transaction(async (tx): Promise<Begun> => {
    const request = await exportRequestRepository.find(tx, exportId, true);
    if (request === undefined || !isOpen(request)) return { step: 'skipped' };
    let current = request;
    if (current.state === 'REQUESTED') {
      const moved = await exportRequestRepository.markPreparing(tx, current.id);
      if (moved === undefined) return { step: 'skipped' };
      current = moved;
    }
    // an erased user's export is FAILED: nothing is built and nothing is published
    if (await ownerErased(runtime, tx, current)) {
      await failRequest(runtime, tx, actor, current, { cause: 'user_erased' });
      return { step: 'erased' };
    }
    return {
      step: 'build',
      request: current,
      section: await buildIdentitySection(runtime, tx, current.userId),
    };
  });
}

type Built =
  | { readonly complete: true; readonly bundleBytes: number }
  | { readonly complete: false; readonly missing: readonly string[] };

/** Step 2, no transaction: Identity's section, the other sections and, when all are there, the bundle. */
async function build(
  runtime: CommandRuntime,
  storage: PrivacyExportStorage,
  exportId: string,
  section: Uint8Array,
  stop: AbortSignal,
): Promise<Built> {
  // idempotent: an existing object counts as written, and the bundle is built from what is STORED
  await storage.write(
    exportId,
    `${IDENTITY_SECTION}.json`,
    { bytes: section, contentType: JSON_TYPE },
    contextOf(runtime, stop),
  );
  const missing: string[] = [];
  for (const domain of EXPORT_SECTION_DOMAINS) {
    if (!(await storage.exists(exportId, `${domain}.json`, contextOf(runtime, stop)))) {
      missing.push(domain);
    }
  }
  if (missing.length > 0) return { complete: false, missing };
  const files: { name: string; bytes: Uint8Array }[] = [];
  for (const name of [IDENTITY_SECTION, ...EXPORT_SECTION_DOMAINS]) {
    const bytes = await storage.read(exportId, `${name}.json`, contextOf(runtime, stop));
    // a section that vanished between the check and the read is a missing section: it falls
    // through to the age check, so it can never keep a request open past the deadline
    if (bytes === undefined) return { complete: false, missing: [name] };
    files.push({ name: `${name}.json`, bytes });
  }
  const index = encode({
    format: EXPORT_FORMAT,
    format_version: EXPORT_FORMAT_VERSION,
    export_id: exportId,
    generated_at: runtime.clock().toISOString(),
    files: files.map((file) => ({ name: file.name, bytes: file.bytes.byteLength })),
  });
  await storage.write(
    exportId,
    'bundle.zip',
    {
      bytes: buildZip([{ name: 'index.json', bytes: index }, ...files]),
      contentType: 'application/zip',
    },
    contextOf(runtime, stop),
  );
  // the size of what is STORED (a write that met an existing object counts as written), not of
  // what this attempt built (HIGH review): another run may have stored a different bundle first
  const stored = await storage.size(exportId, 'bundle.zip', contextOf(runtime, stop));
  if (stored === undefined || stored < 1) throw new TypeError('the bundle is not stored');
  return { complete: true, bundleBytes: stored };
}

/**
 * Step 3, one short transaction: the owner, then the request, are locked and checked again, and the request
 * is marked. The order is the erasure's own (the person, then their requests), so the two never wait for
 * each other: an erasure still open is waited for and then wins, a later one waits for this step. `closed` means
 * it stopped being this run's to finish (the owner was erased, or it failed) while step 2 ran, so the
 * files written there must go.
 */
function finish(
  { runtime, database }: PrivacyExportPreparationDeps,
  actor: SystemActor,
  exportId: string,
  built: Built,
  failAfterMs: number,
): Promise<Outcome | 'closed'> {
  return database.transaction(async (tx): Promise<Outcome | 'closed'> => {
    const found = await exportRequestRepository.find(tx, exportId);
    if (found === undefined) return 'closed';
    const owner = await runtime.store.lockUserForDeletionRequest(tx, found.userId);
    const request = await exportRequestRepository.find(tx, exportId, true);
    if (request === undefined) return 'closed';
    if (owner !== 'ok') {
      if (isOpen(request)) {
        await failRequest(runtime, tx, actor, request, { cause: 'user_erased' });
      }
      return 'closed';
    }
    // another run finished it: its READY describes the stored bundle, which stays
    if (request.state === 'READY') return 'skipped';
    if (request.state !== 'PREPARING') return 'closed';
    const now = runtime.clock();
    if (built.complete) {
      const ready = await exportRequestRepository.markReady(tx, {
        id: request.id,
        readyAt: now,
        bundleBytes: built.bundleBytes,
      });
      if (ready === undefined) throw new TypeError('the export request is no longer PREPARING');
      await audit(runtime, tx, {
        actor,
        action: 'identity.export.ready',
        resource: { type: 'export_request', id: ready.id },
        before: { state: 'PREPARING' },
        after: { state: 'READY' },
      });
      await runtime.outbox.append(tx, readyEvent(actor, ready, now));
      return 'ready';
    }
    // failAfterMs is a required setting of the runtime (founder data, never a code default)
    if (request.requestedAt.getTime() + failAfterMs <= now.getTime()) {
      await failRequest(runtime, tx, actor, request, { missing_sections: built.missing });
      return 'failed';
    }
    return 'waiting';
  });
}

async function prepareOne(
  deps: PrivacyExportPreparationDeps,
  actor: SystemActor,
  exportId: string,
  stop: AbortSignal,
): Promise<Outcome> {
  const { runtime, database } = deps;
  const exportRuntime = runtime.privacyExport;
  if (exportRuntime === undefined) return 'skipped';
  const { storage, failAfterMs } = exportRuntime;
  const begun = await begin(deps, actor, exportId);
  if (begun.step === 'skipped') return 'skipped';
  if (begun.step === 'build') {
    const built = await build(runtime, storage, exportId, begun.section, stop);
    const outcome = await finish(deps, actor, exportId, built, failAfterMs);
    if (outcome !== 'closed') return outcome;
  }
  // the request is closed: its files go now; what cannot be removed is left to the cleanup pass, which
  // visits every failed request and every erased user's, and again for EXPORT_CLEANUP_RESWEEP_MS
  try {
    await removeObjects(runtime, storage, exportId, stop);
    // found erased before anything was written: recorded here, as the audit row above says why. A request
    // closed while this run was building is recorded by the cleanup pass, with its own audit row
    if (begun.step === 'erased') {
      await database.transaction((tx) =>
        exportRequestRepository.markObjectsDeleted(tx, { id: exportId, at: runtime.clock() }),
      );
    }
  } catch (error) {
    runtime.logger.warn('privacy export files left to the cleanup pass', describeError(error));
  }
  return 'failed';
}

/**
 * A request past its failure setting is FAILED even when its preparation keeps throwing (a store that
 * always errors must not keep it open past the deadline, HIGH review): called from the job's catch, in a
 * transaction of its own. Idempotent: anything but an open overdue request is left alone.
 */
async function failIfOverdue(
  deps: PrivacyExportPreparationDeps,
  actor: SystemActor,
  exportId: string,
): Promise<boolean> {
  const { runtime } = deps;
  const exportRuntime = runtime.privacyExport;
  if (exportRuntime === undefined) return false;
  return deps.database.transaction(async (tx) => {
    const request = await exportRequestRepository.find(tx, exportId, true);
    if (request === undefined || !isOpen(request)) return false;
    if (request.requestedAt.getTime() + exportRuntime.failAfterMs > runtime.clock().getTime()) {
      return false;
    }
    await failRequest(runtime, tx, actor, request, { cause: 'overdue_after_error' });
    return true;
  });
}

export function createPrivacyExportPreparationJob(
  deps: PrivacyExportPreparationDeps,
): ScheduledJob {
  const { runtime } = deps;
  // fail closed at construction: the actor must be registered before any run
  const actor = actorOf(runtime, PRIVACY_EXPORT_ASSEMBLY_ACTOR_KEY);
  const logger = runtime.logger.child({ job: PRIVACY_EXPORT_JOB_NAME });
  async function run(context: JobRunContext): Promise<JobRunResult> {
    if (runtime.privacyExport === undefined) {
      logger.info('privacy export deferred: no export storage composed', { prepared: 0 });
      return { outcome: 'succeeded', summary: { deferred: 'no-export-storage' } };
    }
    const open = await deps.database.transaction((tx) =>
      exportRequestRepository.listOpen(tx, PRIVACY_EXPORT_BATCH),
    );
    const counts = { ready: 0, waiting: 0, failed: 0, errors: 0 };
    // the run's own end, for the storage calls: the scheduler stops, or the bound passes
    const stop = AbortSignal.any([context.signal, AbortSignal.timeout(context.runBoundMs)]);
    const stopped = (): boolean => stop.aborted || context.boundReached();
    for (const id of open) {
      if (stopped()) {
        return { outcome: 'interrupted', summary: { ...counts, open: open.length } };
      }
      try {
        const outcome = await prepareOne(deps, actor, id, stop);
        if (outcome === 'ready') counts.ready += 1;
        else if (outcome === 'failed') counts.failed += 1;
        else counts.waiting += 1;
      } catch (error) {
        // a call cut short by the end of the run is an interruption, not a failure of the store
        const interrupted = stopped();
        if (!interrupted) {
          counts.errors += 1;
          logger.error('privacy export preparation failed', describeError(error));
        }
        try {
          if (await failIfOverdue(deps, actor, id)) counts.failed += 1;
        } catch (second) {
          logger.error('privacy export overdue check failed', describeError(second));
        }
        if (interrupted) {
          return { outcome: 'interrupted', summary: { ...counts, open: open.length } };
        }
      }
    }
    return {
      outcome: counts.errors > 0 ? 'partial' : 'succeeded',
      summary: { ...counts, open: open.length },
    };
  }
  return Object.freeze({
    name: PRIVACY_EXPORT_JOB_NAME,
    intervalMs: deps.settings.intervalMs,
    runBoundMs: deps.settings.runBoundMs,
    run,
  });
}

// -- retention and cleanup ------------------------------------------------------------------

export const PRIVACY_EXPORT_CLASS_ID = 'identity-privacy-export';

function assertRetentionActor(actor: unknown, where: string, registry: SystemActorRegistry): void {
  const candidate = isRecord(actor) ? actor : {};
  if (
    actorViolation(candidate.type, candidate.id, registry) !== undefined ||
    candidate.type !== 'system' ||
    typeof candidate.id !== 'string' ||
    candidate.id.toLowerCase() !== systemActorId(RETENTION_EXPIRY_ACTOR_KEY, registry).toLowerCase()
  ) {
    throw new TypeError(
      `${where}: actor must be the system actor ${RETENTION_EXPIRY_ACTOR_KEY} (ADR-0012; FIX-DATA-007)`,
    );
  }
}

function assertTimes(input: unknown, where: string): asserts input is RetentionOverdueInput {
  if (!isRecord(input) || !isDate(input.asOf) || !isDate(input.cutoff)) {
    throw new TypeError(`${where}: asOf and cutoff must be valid Dates`);
  }
  if (input.cutoff.getTime() > input.asOf.getTime()) {
    throw new TypeError(`${where}: cutoff must not be later than asOf`);
  }
}

/** The retention contract's batch bound, checked before any statement is sent. */
function assertBatchSize(batchSize: unknown, where: string): void {
  if (
    typeof batchSize !== 'number' ||
    !Number.isInteger(batchSize) ||
    batchSize < 1 ||
    batchSize > MAX_RETENTION_BATCH_SIZE
  ) {
    throw new TypeError(
      `${where}: batchSize must be an integer from 1 to ${String(MAX_RETENTION_BATCH_SIZE)}`,
    );
  }
}

export function createPrivacyExportRetention(
  options: { readonly registry?: SystemActorRegistry } = {},
): RetentionOperation {
  const registry = options.registry ?? SYSTEM_ACTORS;
  return Object.freeze({
    async expire(tx: Transaction, input: RetentionExpireInput) {
      const where = 'PRIVACY_EXPORT_RETENTION.expire';
      assertRetentionActor(isRecord(input) ? input.actor : undefined, where, registry);
      assertTimes(input, where);
      assertBatchSize(input.batchSize, where);
      const deleted = await exportRequestRepository.expireReady(tx, {
        cutoff: input.cutoff,
        asOf: input.asOf,
        batchSize: input.batchSize,
      });
      return Object.freeze({ deleted });
    },
    async oldestOverdue(tx: Transaction, input: RetentionOverdueInput) {
      assertTimes(input, 'PRIVACY_EXPORT_RETENTION.oldestOverdue');
      const anchor = await exportRequestRepository.oldestOverdueReady(tx, input.cutoff);
      // the oldest overdue request became due one window (asOf - cutoff) after its ready_at
      return anchor === null
        ? null
        : new Date(anchor.getTime() + (input.asOf.getTime() - input.cutoff.getTime()));
    },
  });
}

/** The operation `fixora-worker` binds to `identity-privacy-export`; accepts only `retention-expiry`. */
export const PRIVACY_EXPORT_RETENTION: RetentionOperation = createPrivacyExportRetention();

/** The section writers' question, answered by the owner of the request (`CustomerIdentityWorker`). */
export const exportSectionState = (
  tx: Transaction,
  exportId: string,
): Promise<ExportSectionState> => exportRequestRepository.sectionState(tx, exportId);

/**
 * For the section writers (FIX-PROD-005 plan section 17): the homes this person can open in the app now,
 * through an active grant of a household they belong to. A grant made to a person directly opens nothing
 * in the app (`authorization-repository.ts`), so it does not count here either. None unless the account
 * is active, because nobody else can open the app.
 */
export async function openHomes(
  runtime: CommandRuntime,
  tx: Transaction,
  userId: string,
): Promise<ReadonlySet<string>> {
  const account = await runtime.store.loadAccount(tx, userId);
  if (account?.user.status !== 'ACTIVE') return new Set();
  const grants = await applicationRepository.listAccessibleGrants(tx, userId);
  return new Set(
    grants.flatMap((grant) => (grant.granteeType === 'household' ? [grant.propertyId] : [])),
  );
}

export interface ExportCleanupSummary {
  readonly examined: number;
  readonly deleted: number;
  /** Requests left for the next pass: a storage failure leaves the objects and the row as they were. */
  readonly retained: number;
}

/**
 * Deletes the objects of EXPIRED or FAILED requests: every file the export may have written. The
 * store's `delete` is idempotent and confirmed; any failure leaves the row for a later pass, behind
 * the others, so a row is marked only after the objects are gone. The deletes run with no transaction open
 * (G-PROD-004-1); a closed request never opens again, so nothing needs to be held while they run.
 */
export async function runExportObjectCleanupPass(
  runtime: CommandRuntime,
  database: Pick<Database, 'transaction'>,
  options: { readonly actor: unknown; readonly batchSize: number; readonly signal?: AbortSignal },
): Promise<ExportCleanupSummary> {
  const where = 'runExportObjectCleanupPass';
  const registry = runtime.systemActors?.registry ?? SYSTEM_ACTORS;
  const expected = systemActorId(PRIVACY_EXPORT_CLEANUP_ACTOR_KEY, registry).toLowerCase();
  const candidate = isRecord(options.actor) ? options.actor : {};
  if (
    candidate.type !== 'system' ||
    typeof candidate.id !== 'string' ||
    candidate.id.toLowerCase() !== expected
  ) {
    throw new TypeError(
      `${where}: actor must be the registered system actor ${PRIVACY_EXPORT_CLEANUP_ACTOR_KEY}`,
    );
  }
  if (!Number.isSafeInteger(options.batchSize) || options.batchSize < 1) {
    throw new TypeError(`${where}: batchSize must be a positive integer`);
  }
  const exportRuntime = runtime.privacyExport;
  if (exportRuntime === undefined) return Object.freeze({ examined: 0, deleted: 0, retained: 0 });
  const actor = { type: 'system' as const, id: expected };
  const due = await database.transaction((tx) =>
    exportRequestRepository.listCleanup(tx, {
      limit: options.batchSize,
      resweepSince: new Date(runtime.clock().getTime() - EXPORT_CLEANUP_RESWEEP_MS),
    }),
  );
  let deleted = 0;
  let retained = 0;
  for (const id of due) {
    if (options.signal?.aborted === true) {
      retained += 1;
      continue;
    }
    try {
      await removeObjects(runtime, exportRuntime.storage, id, options.signal);
      await database.transaction(async (tx) => {
        const request = await exportRequestRepository.find(tx, id, true);
        if (request === undefined) return;
        // a re-sweep of a request already marked only deletes again (idempotent) and records nothing new
        if (request.objectsDeletedAt !== null) {
          await exportRequestRepository.moveToBack(tx, request.id);
          return;
        }
        await exportRequestRepository.markObjectsDeleted(tx, {
          id: request.id,
          at: runtime.clock(),
        });
        await audit(runtime, tx, {
          actor,
          action: 'identity.export.objects_deleted',
          resource: { type: 'export_request', id: request.id },
          after: { state: request.state },
        });
      });
      deleted += 1;
    } catch (error) {
      retained += 1;
      runtime.logger.warn('export object cleanup retained a request', {
        error_code: isRecord(error) && typeof error.code === 'string' ? error.code : 'UNKNOWN',
      });
      // the next pass starts with the requests this one did not reach
      try {
        await database.transaction((tx) => exportRequestRepository.moveToBack(tx, id));
      } catch {
        // the database does not answer either: the request keeps its place
      }
    }
  }
  return Object.freeze({ examined: due.length, deleted, retained });
}
