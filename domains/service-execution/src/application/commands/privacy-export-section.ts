import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import { recordAuditEvent } from '@fixora/platform-audit';
import type { Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { type EventConsumer, defineEventConsumer, fileAround } from '@fixora/platform-idempotency';
import type { PrivacyExportStorage } from '@fixora/platform-storage';
import { isRecord } from '@fixora/shared-types';

import {
  toInstalledPartDto,
  toScopeChangeDto,
  toScopeVersionDto,
  toServiceOutcomeDto,
  toTechnicianFindingDto,
} from '../../domain/aggregates/dto.js';
import type { WorkOrder } from '../../domain/aggregates/model.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { listOwnConcerns } from '../../infrastructure/repositories/privacy-export-read.js';
import {
  scopeChangeRepository,
  workOrderRepository,
} from '../../infrastructure/repositories/repositories.js';
import { COMPLETED_WORK_STATES } from '../queries/queries.js';

/**
 * The Service Execution consumer of `PRIVACY_EXPORT_REQUESTED` (FIX-PROD-005 plan section 17, proposed;
 * FIX-ID-006 Part C): the person's own problem reports, and the jobs of their own requests as the app
 * shows them to the person who booked, as a private object
 * `exports/privacy/<export-id>/service-execution.json`. The rules are those of the app's reads: the
 * scope with its prices is the booker's, and findings, parts and the outcome are shown once the work is
 * completed, only the ones nothing replaced. Never a technician, a file, a task or a staff record.
 * The file is written with no transaction open (G-PROD-004-1), as the other sections are.
 */
export const PRIVACY_EXPORT_CONSUMER = 'service-execution.privacy-export';
export const PRIVACY_EXPORT_SECTION = 'service-execution';
export const PRIVACY_EXPORT_SECTION_FILE = 'service-execution.json';
const PRIVACY_EXPORT_REQUESTED_EVENT_TYPE = 'fixora.customer_identity.privacy_export_requested';

export interface PrivacyExportSectionDeps {
  readonly storage: PrivacyExportStorage;
  /** An engineering bound on one storage call, not a business value. */
  readonly storageTimeoutMs: number;
  /**
   * Customer & Identity's answer, read in the given transaction and held until it ends: `open` while
   * the export takes sections, `ready` once its bundle is stored, `closed` when it failed, expired or
   * its person is erased (G-PROD-004-1). `closed` is final.
   */
  readonly exportState: (tx: Transaction, exportId: string) => Promise<'open' | 'ready' | 'closed'>;
  /**
   * In the given transaction: the requests this person made for a home they can open now (Marketplace
   * Fulfillment and Customer & Identity, through the composition).
   */
  readonly openOwnRequestIds: (tx: Transaction, userId: string) => Promise<readonly string[]>;
}

/** The rows nothing replaced: what the person who booked reads (`currentForHousehold`). */
function current<T extends { readonly id: string }>(
  rows: readonly T[],
  replaces: (row: T) => string | null,
): readonly T[] {
  const replaced = new Set(rows.map(replaces));
  return rows.filter((row) => !replaced.has(row.id));
}

async function jobOf(tx: Transaction, workOrder: WorkOrder) {
  const { id } = workOrder;
  const versions = await workOrderRepository.listScopeVersions(tx, id);
  const changes = await scopeChangeRepository.listScopeChanges(tx, id);
  const job = {
    work_order_id: id,
    service_request_id: workOrder.serviceRequestId,
    state: workOrder.state,
    state_changed_at: workOrder.stateChangedAt.toISOString(),
    scope_versions: versions.map(toScopeVersionDto),
    scope_changes: changes.map(toScopeChangeDto),
  };
  if (!(COMPLETED_WORK_STATES as readonly string[]).includes(workOrder.state)) return job;
  const findings = await workOrderRepository.listFindings(tx, id);
  const parts = await workOrderRepository.listInstalledParts(tx, id);
  const outcomes = await workOrderRepository.listServiceOutcomes(tx, id);
  const outcome = current(outcomes, (row) => row.supersedesOutcomeId).at(-1);
  return {
    ...job,
    findings: current(findings, (row) => row.supersedesFindingId).map(toTechnicianFindingDto),
    installed_parts: current(parts, (row) => row.supersedesInstalledPartId).map(toInstalledPartDto),
    outcome: outcome === undefined ? null : toServiceOutcomeDto(outcome),
  };
}

async function buildSection(deps: PrivacyExportSectionDeps, tx: Transaction, userId: string) {
  const jobs = [];
  for (const requestId of await deps.openOwnRequestIds(tx, userId)) {
    for (const workOrder of await workOrderRepository.listWorkOrdersForServiceRequest(
      tx,
      requestId,
    )) {
      jobs.push(await jobOf(tx, workOrder));
    }
  }
  return {
    section: PRIVACY_EXPORT_SECTION,
    user_id: userId,
    jobs,
    problem_reports: (await listOwnConcerns(tx, userId)).map((concern) => ({
      problem_report_id: concern.id,
      work_order_id: concern.workOrderId,
      statement: concern.statement,
      reported_at: concern.reportedAt.toISOString(),
    })),
  };
}

function payloadOf(event: EventEnvelope): { readonly exportId: string; readonly userId: string } {
  const payload: unknown = event.payload;
  if (
    !isRecord(payload) ||
    typeof payload.export_id !== 'string' ||
    typeof payload.user_id !== 'string' ||
    !isUuid(payload.export_id.toLowerCase()) ||
    !isUuid(payload.user_id.toLowerCase())
  ) {
    throw new TypeError(`${PRIVACY_EXPORT_CONSUMER}: the payload is invalid`);
  }
  return { exportId: payload.export_id.toLowerCase(), userId: payload.user_id.toLowerCase() };
}

export function createPrivacyExportConsumer(deps: PrivacyExportSectionDeps): EventConsumer {
  const actor = {
    type: 'system' as const,
    id: systemActorId(PRIVACY_EXPORT_CONSUMER, SYSTEM_ACTORS),
  };
  const storageCall = () => ({
    correlationId: randomUUID(),
    cancellation: AbortSignal.timeout(deps.storageTimeoutMs),
  });
  return defineEventConsumer({
    name: PRIVACY_EXPORT_CONSUMER,
    eventType: PRIVACY_EXPORT_REQUESTED_EVENT_TYPE,
    versions: [1],
    around: fileAround({
      consumer: PRIVACY_EXPORT_CONSUMER,
      async read(tx, event) {
        const { exportId, userId } = payloadOf(event);
        if ((await deps.exportState(tx, exportId)) !== 'open') return undefined;
        const section = await buildSection(deps, tx, userId);
        return new TextEncoder().encode(JSON.stringify(section, null, '  '));
      },
      write: (bytes, event) =>
        deps.storage.write(
          payloadOf(event).exportId,
          PRIVACY_EXPORT_SECTION_FILE,
          { bytes, contentType: 'application/json' },
          storageCall(),
        ),
      wanted: async (tx, event) =>
        (await deps.exportState(tx, payloadOf(event).exportId)) !== 'closed',
      remove: (event) =>
        deps.storage.remove(payloadOf(event).exportId, PRIVACY_EXPORT_SECTION_FILE, storageCall()),
    }),
    async handle(tx, event: EventEnvelope) {
      const { exportId } = payloadOf(event);
      // asked again here: `ready` holds this section already, so its row is still recorded
      if ((await deps.exportState(tx, exportId)) === 'closed') return 'skipped';
      await recordAuditEvent(tx, {
        actor,
        action: 'service.privacy_export.section_written',
        resource: { type: 'export_request', id: exportId },
        after: { section: PRIVACY_EXPORT_SECTION },
      });
      return 'applied';
    },
  });
}
