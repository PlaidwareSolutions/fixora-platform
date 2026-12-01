import {
  type AuditEventQuery,
  type AuditEventView,
  listAuditEventPage,
  recordAuditEvent,
  revealAuditEventText,
} from '@fixora/platform-audit';
import type { Database } from '@fixora/platform-database';
import {
  type JobFailureQuery,
  type JobFailureView,
  listJobFailurePage,
} from '@fixora/platform-outbox';
import { AppError } from '@fixora/platform-errors';
import type { JsonValue } from '@fixora/shared-types';

import { PLATFORM_RECORD_NOT_FOUND } from '../routes/platform-records.js';

/**
 * The staff reads of platform records (FIX-PLAT-009, plan decisions D-1, D-6, D-8). Each read runs
 * in one transaction on the request pool: the owning package's page, then the audit row of the
 * read itself (OD-W8-08 A: every read is logged), then the commit. The page is returned only after
 * that commit, so a read whose audit row cannot be written returns nothing. The audit row names the
 * staff user, the action and the validated filters (uuids, codes, instants; never free text) and
 * how many rows were returned; it has no resource. Authorization happened before, in the pipeline.
 */

export const AUDIT_EVENT_LIST_ACTION = 'audit-event.list';
export const JOB_FAILURE_LIST_ACTION = 'job-failure.list';
export const AUDIT_EVENT_REVEAL_ACTION = 'audit-event.reveal';
export const AUDIT_EVENT_RESOURCE_TYPE = 'audit_event';

export interface AuditEventDto {
  readonly audit_id: string;
  readonly actor_type: string | null;
  readonly actor_id: string | null;
  readonly action: string | null;
  readonly resource_type: string | null;
  readonly resource_id: string | null;
  readonly request_id: string | null;
  readonly correlation_id: string | null;
  readonly occurred_at: string;
  readonly reason_recorded: boolean;
  readonly before_recorded: boolean;
  readonly after_recorded: boolean;
  readonly withheld: readonly string[];
}

export interface JobFailureDto {
  readonly job_failure_id: string;
  readonly job_type: string | null;
  readonly job_id: string | null;
  readonly entity_type: string | null;
  readonly entity_id: string | null;
  readonly last_error_code: string | null;
  readonly attempt_count: number;
  readonly first_failed_at: string;
  readonly last_failed_at: string;
  readonly status: 'open' | 'resolved';
  readonly resolved_at: string | null;
  readonly correlation_id: string | null;
  readonly ops_case_id: string | null;
  readonly withheld: readonly string[];
}

export interface AuditEventListDto {
  readonly audit_events: readonly AuditEventDto[];
  readonly next_after: string | null;
}

export interface JobFailureListDto {
  readonly job_failures: readonly JobFailureDto[];
  readonly next_after: string | null;
}

/** One audit row's free text, as stored (FIX-MGMT-013 D-4). */
export interface RevealedAuditEventDto {
  readonly audit_id: string;
  readonly reason: string | null;
  readonly before_summary: JsonValue | null;
  readonly after_summary: JsonValue | null;
}

export interface PlatformRecordReads {
  listAuditEvents(viewerUserId: string, query: AuditEventQuery): Promise<AuditEventListDto>;
  listJobFailures(viewerUserId: string, query: JobFailureQuery): Promise<JobFailureListDto>;
  revealAuditEvent(
    viewerUserId: string,
    auditId: string,
    reason: string,
  ): Promise<RevealedAuditEventDto>;
}

function auditDto(row: AuditEventView): AuditEventDto {
  return Object.freeze({
    audit_id: row.auditId,
    actor_type: row.actorType,
    actor_id: row.actorId,
    action: row.action,
    resource_type: row.resourceType,
    resource_id: row.resourceId,
    request_id: row.requestId,
    correlation_id: row.correlationId,
    occurred_at: row.occurredAt,
    reason_recorded: row.reasonRecorded,
    before_recorded: row.beforeRecorded,
    after_recorded: row.afterRecorded,
    withheld: row.withheld,
  });
}

function failureDto(row: JobFailureView): JobFailureDto {
  return Object.freeze({
    job_failure_id: row.jobFailureId,
    job_type: row.jobType,
    job_id: row.jobId,
    entity_type: row.entityType,
    entity_id: row.entityId,
    last_error_code: row.lastErrorCode,
    attempt_count: row.attemptCount,
    first_failed_at: row.firstFailedAt,
    last_failed_at: row.lastFailedAt,
    status: row.status,
    resolved_at: row.resolvedAt,
    correlation_id: row.correlationId,
    ops_case_id: row.opsCaseId,
    withheld: row.withheld,
  });
}

/** The validated filters as the read's audit row records them: only the keys given. */
export function auditFilterSummary(query: AuditEventQuery): Record<string, JsonValue> {
  const summary: Record<string, JsonValue> = {};
  if (query.resource !== undefined) {
    summary.resource_type = query.resource.type;
    if (query.resource.id !== undefined) summary.resource_id = query.resource.id;
  }
  if (query.actorId !== undefined) summary.actor_id = query.actorId;
  if (query.action !== undefined) summary.action = query.action;
  if (query.occurredFrom !== undefined) summary.occurred_from = query.occurredFrom.toISOString();
  if (query.occurredBefore !== undefined)
    summary.occurred_before = query.occurredBefore.toISOString();
  if (query.after !== undefined) summary.after = query.after;
  return summary;
}

export function jobFailureFilterSummary(query: JobFailureQuery): Record<string, JsonValue> {
  const summary: Record<string, JsonValue> = {};
  if (query.status !== undefined) summary.status = query.status;
  if (query.jobType !== undefined) summary.job_type = query.jobType;
  if (query.entity !== undefined) {
    summary.entity_type = query.entity.type;
    summary.entity_id = query.entity.id;
  }
  if (query.failedFrom !== undefined) summary.failed_from = query.failedFrom.toISOString();
  if (query.failedBefore !== undefined) summary.failed_before = query.failedBefore.toISOString();
  if (query.after !== undefined) summary.after = query.after;
  return summary;
}

export function createPlatformRecordReads(options: {
  readonly database: Database;
}): PlatformRecordReads {
  const { database } = options;
  return Object.freeze({
    listAuditEvents: (viewerUserId: string, query: AuditEventQuery) =>
      database.transaction(async (tx) => {
        const page = await listAuditEventPage(tx, query);
        await recordAuditEvent(tx, {
          actor: { type: 'user', id: viewerUserId },
          action: AUDIT_EVENT_LIST_ACTION,
          after: {
            filters: auditFilterSummary(query),
            returned: page.rows.length,
            more: page.nextAfter !== null,
          },
        });
        return Object.freeze({
          audit_events: Object.freeze(page.rows.map(auditDto)),
          next_after: page.nextAfter,
        });
      }),
    listJobFailures: (viewerUserId: string, query: JobFailureQuery) =>
      database.transaction(async (tx) => {
        const page = await listJobFailurePage(tx, query);
        await recordAuditEvent(tx, {
          actor: { type: 'user', id: viewerUserId },
          action: JOB_FAILURE_LIST_ACTION,
          after: {
            filters: jobFailureFilterSummary(query),
            returned: page.rows.length,
            more: page.nextAfter !== null,
          },
        });
        return Object.freeze({
          job_failures: Object.freeze(page.rows.map(failureDto)),
          next_after: page.nextAfter,
        });
      }),
    // FIX-MGMT-013 D-4 (OD-PLAT-009-01 A): the row's text, then the reveal's own audit row, then the
    // commit; the text is returned only after that commit. The reveal's row names the revealed row
    // and which of its fields held something, with the revealer's reason; it never copies the text.
    // An unknown row writes nothing.
    revealAuditEvent: (viewerUserId: string, auditId: string, reason: string) =>
      database.transaction(async (tx) => {
        const revealed = await revealAuditEventText(tx, auditId);
        if (revealed === null) throw new AppError(PLATFORM_RECORD_NOT_FOUND);
        const shown: string[] = [];
        if (revealed.reason !== null) shown.push('reason');
        if (revealed.beforeSummary !== null) shown.push('before_summary');
        if (revealed.afterSummary !== null) shown.push('after_summary');
        await recordAuditEvent(tx, {
          actor: { type: 'user', id: viewerUserId },
          action: AUDIT_EVENT_REVEAL_ACTION,
          resource: { type: AUDIT_EVENT_RESOURCE_TYPE, id: revealed.auditId },
          reason,
          after: { revealed: shown },
        });
        return Object.freeze({
          audit_id: revealed.auditId,
          reason: revealed.reason,
          before_summary: revealed.beforeSummary,
          after_summary: revealed.afterSummary,
        });
      }),
  });
}
