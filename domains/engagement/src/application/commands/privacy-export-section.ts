import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import { type EventConsumer, defineEventConsumer } from '@fixora/platform-idempotency';
import type { PrivacyExportStorage } from '@fixora/platform-storage';

import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import { isRecord, isUuid } from '../../domain/value-objects/checks.js';
import { derivedOperationId } from '../../domain/value-objects/operation-ids.js';
import { actorIdOf } from './consumers.js';
import type { EngagementRuntime } from './runtime.js';

/**
 * The Engagement consumer of `PRIVACY_EXPORT_REQUESTED` (FIX-ENG-004 plan D-11; FIX-ID-006 Part C,
 * plan C2 to C4; founder round 15; OD-ENG-001-02 option A, lead-adopted): builds the requester's own
 * engagement section from this domain's own tables and writes it as a private object
 * `exports/privacy/<export-id>/engagement.json` through the storage port. The section holds the
 * requester's notifications, their delivery attempts, preference projections, suppressions and
 * review requests: identifiers, closed codes, flags and instants. Never another person's record, a
 * provider reference (adapter metadata, invariant 5), template wording, a reason text or an address.
 * Idempotent: the storage refuses to overwrite an object that exists, and a retry rewrites nothing.
 * FIX-ENG-005 F-2: a redelivery that reaches the handler without the platform marker (the
 * FIX-ENG-004 house test) writes nothing and no second audit row: the section is held by an
 * operation key derived from the consumer and the export, claimed in the transaction of its audit row
 * (the `recordNeedsPerson` shape of `consumers.ts`), so an export the cleanup already removed is
 * never written again. Customer & Identity's assembly collects the object (its expected-section list
 * names `engagement`).
 */
export const PRIVACY_EXPORT_CONSUMER = 'engagement.privacy-export';
export const PRIVACY_EXPORT_SECTION = 'engagement';
export const PRIVACY_EXPORT_SECTION_FILE = 'engagement.json';

export interface PrivacyExportSectionDeps {
  readonly storage: PrivacyExportStorage;
  /** An engineering bound on one storage call, not a business value. */
  readonly storageTimeoutMs: number;
}

export function createPrivacyExportConsumer(
  runtime: EngagementRuntime,
  deps: PrivacyExportSectionDeps,
): EventConsumer {
  return defineEventConsumer({
    name: PRIVACY_EXPORT_CONSUMER,
    eventType: CONSUMED_EVENT_TYPES.PRIVACY_EXPORT_REQUESTED,
    versions: [1],
    async handle(tx, event: EventEnvelope) {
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
      const exportId = payload.export_id.toLowerCase();
      const userId = payload.user_id.toLowerCase();
      const { recorded } = await runtime.operations.recordOperation(
        tx,
        {
          type: 'Notification',
          id: derivedOperationId(PRIVACY_EXPORT_CONSUMER, exportId, 'subject'),
        },
        derivedOperationId(PRIVACY_EXPORT_CONSUMER, exportId, 'section'),
        'WritePrivacyExportSection',
      );
      if (!recorded) return 'skipped';
      const records = await runtime.erasures.readUserRecords(tx, userId);
      const bytes = new TextEncoder().encode(
        JSON.stringify(
          {
            section: PRIVACY_EXPORT_SECTION,
            user_id: userId,
            notifications: records.notifications,
            delivery_attempts: records.deliveryAttempts,
            communication_preferences: records.preferences,
            suppressions: records.suppressions,
            review_requests: records.reviewRequests,
            // FIX-ENG-007 D-14
            promotional_sends: records.promotionalSends,
            marketing_opt_out_requests: records.marketingOptOutRequests,
            // FIX-ENG-008 D-11: the person's own share link; never who joined through it
            referrals: records.referrals,
          },
          null,
          2,
        ),
      );
      await deps.storage.write(
        exportId,
        PRIVACY_EXPORT_SECTION_FILE,
        { bytes, contentType: 'application/json' },
        { correlationId: randomUUID(), cancellation: AbortSignal.timeout(deps.storageTimeoutMs) },
      );
      await runtime.audit(tx, {
        actor: { type: 'system', id: actorIdOf(runtime, PRIVACY_EXPORT_CONSUMER) },
        action: 'engagement.privacy_export.section_written',
        resource: { type: 'export_request', id: exportId },
        after: { section: PRIVACY_EXPORT_SECTION },
      });
      return 'applied';
    },
  });
}
