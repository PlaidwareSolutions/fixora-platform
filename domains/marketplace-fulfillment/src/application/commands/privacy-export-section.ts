import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import { recordAuditEvent } from '@fixora/platform-audit';
import type { Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { type EventConsumer, defineEventConsumer, fileAround } from '@fixora/platform-idempotency';
import type { PrivacyExportStorage } from '@fixora/platform-storage';
import { isRecord } from '@fixora/shared-types';

import { isUuid } from '../../domain/value-objects/checks.js';
import { questionsOf } from '../../domain/value-objects/homeowner-contact.js';
import { appointmentRepository } from '../../infrastructure/repositories/appointment-repository.js';
import { dispatchAttemptRepository } from '../../infrastructure/repositories/dispatch-attempt-repository.js';
import { listOwnRequests } from '../../infrastructure/repositories/privacy-export-read.js';

/**
 * The Marketplace Fulfillment consumer of `PRIVACY_EXPORT_REQUESTED` (FIX-PROD-005 plan section 17;
 * FIX-ID-006 Part C): the requests this person made, as a private object
 * `exports/privacy/<export-id>/marketplace-fulfillment.json`. A request's state and appointments are in
 * it only while the person can still open that home in the app. So is a question from Fixora that they did
 * not answer; their own answer is theirs and always in it (G-ID-009-4), without who asked. Never a technician, an offer, a
 * decision, another person's request or their own times offered at booking.
 * The file is written with no transaction open (G-PROD-004-1), as the other sections are.
 */
export const PRIVACY_EXPORT_CONSUMER = 'marketplace-fulfillment.privacy-export';
export const PRIVACY_EXPORT_SECTION = 'marketplace-fulfillment';
export const PRIVACY_EXPORT_SECTION_FILE = 'marketplace-fulfillment.json';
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
  /** Customer & Identity's answer, in the given transaction: the homes this person can open now. */
  readonly openHomes: (tx: Transaction, userId: string) => Promise<ReadonlySet<string>>;
}

async function buildSection(deps: PrivacyExportSectionDeps, tx: Transaction, userId: string) {
  const homes = await deps.openHomes(tx, userId);
  const requests = [];
  for (const request of await listOwnRequests(tx, userId)) {
    const questions = questionsOf(await dispatchAttemptRepository.listAttempts(tx, request.id))
      .filter((question) => question.answeredAt !== null || homes.has(request.propertyId))
      .map((question) => ({
        question: 'KEEP_LOOKING_FOR_A_TECHNICIAN',
        asked_at: question.askedAt.toISOString(),
        answer: question.answeredAt === null ? null : 'KEEP_LOOKING',
        answered_at: question.answeredAt?.toISOString() ?? null,
      }));
    const made = {
      service_request_id: request.id,
      trade_code: request.tradeCode,
      postal_code: request.postalCode,
      requested_at: request.requestedAt.toISOString(),
      ...(questions.length === 0 ? {} : { questions_from_fixora: questions }),
    };
    if (!homes.has(request.propertyId)) {
      requests.push(made);
      continue;
    }
    const appointments = await appointmentRepository.listAppointmentsForRequest(tx, request.id);
    requests.push({
      ...made,
      state: request.state,
      state_changed_at: request.stateChangedAt.toISOString(),
      appointments: appointments.map((appointment) => ({
        appointment_id: appointment.id,
        state: appointment.state,
        window_starts_at: appointment.windowStartsAt?.toISOString() ?? null,
        window_ends_at: appointment.windowEndsAt?.toISOString() ?? null,
      })),
    });
  }
  return { section: PRIVACY_EXPORT_SECTION, user_id: userId, service_requests: requests };
}

/**
 * For Service Execution's section, through the composition: the requests this person made for a home
 * they can open now. Only these lead to a job in the copy.
 */
export async function openOwnRequestIds(
  tx: Transaction,
  userId: string,
  homes: ReadonlySet<string>,
): Promise<readonly string[]> {
  const requests = await listOwnRequests(tx, userId);
  return requests.filter((request) => homes.has(request.propertyId)).map(({ id }) => id);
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
        action: 'fulfillment.privacy_export.section_written',
        resource: { type: 'export_request', id: exportId },
        after: { section: PRIVACY_EXPORT_SECTION },
      });
      return 'applied';
    },
  });
}
