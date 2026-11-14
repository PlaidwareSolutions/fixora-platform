import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  IDENTITY_EXPORT_NOT_FOUND,
  IDENTITY_EXPORT_UNAVAILABLE,
  IDENTITY_USER_ERASED,
  IDENTITY_USER_NOT_FOUND,
} from '../../domain/errors/identity-errors.js';
import type { ExportRequest } from '../../infrastructure/repositories/export-request-repository.js';
import {
  type CommandResult,
  type CommandRuntime,
  type UserActor,
  assertUserActor,
  audit,
  iso,
  observe,
  readBody,
} from './command-support.js';
import { appendCommandEvents } from './identity-events.js';
import { declareIdentityPermission } from './permission.js';

/**
 * `RequestDataExport` and `IssueExportDownloadLink` (FIX-ID-006 Part C; plan C1, C5, C6, C9; founder
 * round 15, OD-W2-08). The acting user asks for a copy of their own data and, once it is ready,
 * is handed a short-lived signed read of the bundle. Nothing here builds the export: the request only
 * records itself and publishes `PRIVACY_EXPORT_REQUESTED`, to which each contributing domain answers
 * from its own data (the preparation job assembles the bundle).
 *
 * The three permissions are own-context (the FIX-ID-005 D3 pattern, as the deletion keys): a CLOSED
 * account holder may still ask for, see and download a copy of their data. Both the request and the
 * download need a sign-in within 15 minutes (the route declares it, ADR-0014). Without composed export
 * storage the request fails closed with `IDENTITY_EXPORT_UNAVAILABLE` and writes nothing.
 */

export const DATA_EXPORT_REQUEST = declareIdentityPermission({
  key: 'data-export.request',
  ownContext: true,
  recoveryAllowed: true,
  description:
    "Ask for a copy of one's own data (RequestDataExport). Own-context: open to a suspended or closed account.",
});

export const DATA_EXPORT_READ = declareIdentityPermission({
  key: 'data-export.read',
  ownContext: true,
  recoveryAllowed: true,
  description: "Read the state of one's own data export (GetPrivacyExportStatus). Own-context.",
});

export const DATA_EXPORT_DOWNLOAD = declareIdentityPermission({
  key: 'data-export.download',
  ownContext: true,
  recoveryAllowed: true,
  description:
    "Get a short-lived signed read of one's own finished data export (IssueExportDownloadLink). Own-context.",
});

export interface ExportRequestDto {
  readonly export_id: string;
  /** `REQUESTED` and `PREPARING` read the same to the person; `READY` means a complete bundle exists. */
  readonly state: 'REQUESTED' | 'PREPARING' | 'READY' | 'FAILED' | 'EXPIRED';
  readonly requested_at: string;
  readonly ready_at: string | null;
}

export function exportRequestDto(request: ExportRequest): ExportRequestDto {
  return Object.freeze({
    export_id: request.id,
    state: request.state,
    requested_at: iso(request.requestedAt),
    ready_at: request.readyAt === null ? null : iso(request.readyAt),
  });
}

export interface DataExportInput {
  readonly actor: UserActor;
  /** An absent or empty body only. */
  readonly body?: unknown;
}

export function requestDataExport(
  runtime: CommandRuntime,
  tx: Transaction,
  input: DataExportInput,
): Promise<CommandResult<ExportRequestDto>> {
  return observe(
    runtime,
    { operation: 'RequestDataExport', aggregateType: 'export_request' },
    async () => {
      if (!isRecord(input)) throw new TypeError('RequestDataExport: input must be an object');
      const actor = assertUserActor(input.actor, 'RequestDataExport');
      readBody(input.body, []);
      // fail closed before any statement when no export storage is composed
      if (runtime.privacyExport === undefined) throw new AppError(IDENTITY_EXPORT_UNAVAILABLE);
      const locked = await runtime.store.lockUserForDeletionRequest(tx, actor.userId);
      if (locked === 'not-found') throw new AppError(IDENTITY_USER_NOT_FOUND);
      if (locked === 'erased') throw new AppError(IDENTITY_USER_ERASED);
      const { request, created } = await runtime.store.recordExportRequest(tx, {
        userId: actor.userId,
        requestedAt: runtime.clock(),
      });
      const data = exportRequestDto(request);
      if (!created) return { outcome: 'unchanged', aggregateId: request.id, data, event: null };
      await audit(runtime, tx, {
        actor: { type: 'user', id: actor.userId },
        action: 'identity.export.request',
        resource: { type: 'export_request', id: request.id },
        before: { state: 'NONE' },
        after: { state: request.state },
      });
      return appendCommandEvents(
        runtime,
        tx,
        { type: 'user', id: actor.userId },
        {
          outcome: 'created',
          aggregateId: request.id,
          data,
          event: {
            eventType: 'PRIVACY_EXPORT_REQUESTED',
            aggregateType: 'export_request',
            aggregateId: request.id,
            facts: {
              export_id: request.id,
              user_id: actor.userId,
              requested_at: iso(request.requestedAt),
            },
          },
        },
      );
    },
  );
}

export interface ExportDownloadDto {
  readonly export_id: string;
  /** A bearer link: shown once to the requester, never logged, never stored (the route is not idempotent). */
  readonly download_url: string;
  readonly expires_at: string;
}

/**
 * The signed read of the requester's most recent READY bundle. Another user, a missing, a failed and an
 * expired export are one indistinguishable `IDENTITY_EXPORT_NOT_FOUND`. The audit row names the export
 * and the actor, never the link (AC-09). The route is not idempotent: a stored response would keep the
 * link for 30 days.
 */
export function issueExportDownloadLink(
  runtime: CommandRuntime,
  tx: Transaction,
  input: DataExportInput,
): Promise<CommandResult<ExportDownloadDto>> {
  return observe(
    runtime,
    { operation: 'IssueExportDownloadLink', aggregateType: 'export_request' },
    async () => {
      if (!isRecord(input)) throw new TypeError('IssueExportDownloadLink: input must be an object');
      const actor = assertUserActor(input.actor, 'IssueExportDownloadLink');
      readBody(input.body, []);
      if (runtime.privacyExport === undefined) throw new AppError(IDENTITY_EXPORT_UNAVAILABLE);
      const ready = await runtime.store.findLatestReadyExport(tx, actor.userId);
      if (ready === undefined) throw new AppError(IDENTITY_EXPORT_NOT_FOUND);
      if (ready.objectsDeletedAt !== null) throw new AppError(IDENTITY_EXPORT_NOT_FOUND);
      // the READY window is enforced here, whatever the retention job has done (HIGH review)
      if (
        ready.readyAt === null ||
        ready.readyAt.getTime() + runtime.privacyExport.readyWindowMs <= runtime.clock().getTime()
      ) {
        throw new AppError(IDENTITY_EXPORT_NOT_FOUND);
      }
      const signed = runtime.privacyExport.storage.signDownload(
        ready.id,
        'bundle.zip',
        runtime.privacyExport.downloadLinkSeconds,
      );
      await audit(runtime, tx, {
        actor: { type: 'user', id: actor.userId },
        action: 'identity.export.download_link',
        resource: { type: 'export_request', id: ready.id },
        after: { state: ready.state },
      });
      return {
        outcome: 'changed',
        aggregateId: ready.id,
        data: Object.freeze({
          export_id: ready.id,
          download_url: signed.url.reveal(),
          expires_at: iso(signed.expiresAt),
        }),
        event: null,
      };
    },
  );
}
