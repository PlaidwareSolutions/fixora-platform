import type { Database, Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS } from '@fixora/platform-events';

import { notificationRepository } from '../../infrastructure/repositories/notification-repository.js';
import {
  SETTINGS,
  STAFF,
  type World,
  actorOf,
  ensureCatalogueTemplates,
  inContext,
  newId,
} from './engagement-app.test-support.js';

/**
 * Shared support of the FIX-ENG-005 proving suites (test-only; plan D-4): notices driven to each
 * state through the domain's own commands, and the nothing-written fingerprint (every `engagement`
 * table, every audit row of the actors a suite uses, every outbox row of every Engagement aggregate).
 */

/** The Engagement tables a refusal could write, each fingerprinted as the md5 of its ordered rows. */
export const ENGAGEMENT_TABLES = Object.freeze([
  'message_templates',
  'template_versions',
  'notifications',
  'delivery_attempts',
  'preference_projections',
  'suppressions',
  'reviews',
  'aggregate_operations',
  'erasure_intents',
  // FIX-ENG-008
  'referrals',
  'referral_attributions',
]);

/** The registered actors whose audit rows a fingerprint reads (Engagement's own, plus the users given). */
export const ENGAGEMENT_ACTOR_IDS: readonly string[] = Object.freeze(
  SYSTEM_ACTORS.entries.filter((e) => e.key.startsWith('engagement.')).map((e) => e.actor_id),
);

/**
 * The platform's test readers (`@fixora/platform-audit/testing`, `@fixora/platform-outbox/testing`),
 * passed in by the test file: a support module may not import a `/testing` entry itself.
 */
export interface PlatformReaders {
  readonly audit: (
    database: Database,
    filter: { readonly actorId: string },
  ) => Promise<readonly { audit_id: string; action: string; resource_id: string | null }[]>;
  readonly outbox: (
    database: Database,
    filter: { readonly aggregateId: string },
  ) => Promise<readonly unknown[]>;
}

export async function fingerprint(
  database: () => Database,
  readers: PlatformReaders,
  userIds: readonly string[] = [],
): Promise<string> {
  const tables: Record<string, string> = {};
  const ids = new Set<string>();
  await database().transaction(async (tx) => {
    for (const table of ENGAGEMENT_TABLES) {
      const r = await tx.query<{ h: string }>(
        `SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM engagement.${table} t`,
      );
      tables[table] = r.rows[0]?.h ?? '';
    }
    for (const table of [
      'notifications',
      'suppressions',
      'reviews',
      'erasure_intents',
      'referrals',
    ]) {
      const r = await tx.query<{ id: string }>(`SELECT id FROM engagement.${table}`);
      for (const row of r.rows) ids.add(row.id);
    }
  });
  const audit: unknown[] = [];
  for (const actorId of [...ENGAGEMENT_ACTOR_IDS, STAFF.userId, ...userIds]) {
    const rows = await readers.audit(database(), { actorId });
    audit.push(rows.map((r) => [r.audit_id, r.action, r.resource_id]));
  }
  let outbox = 0;
  for (const id of [...ids].sort()) {
    outbox += (await readers.outbox(database(), { aggregateId: id })).length;
  }
  return JSON.stringify({ tables, audit, outbox });
}

export type Stage = 'CREATED' | 'QUEUED' | 'SENT' | 'DELIVERED' | 'FAILED' | 'RETRYING';

export const CONSUMER = actorOf('engagement.work-completed');
export const SENDER = actorOf('engagement.send-notification');
export const RETRIER = actorOf('engagement.retry-delivery');

/** A notice of `recipient` driven to `stage` through the domain's own commands. */
export async function noticeAt(
  world: World,
  inTx: <T>(work: (tx: Transaction) => Promise<T>) => Promise<T>,
  stage: Stage,
  recipient = newId(),
): Promise<{ readonly id: string; readonly recipient: string; readonly attemptId?: string }> {
  const uow = <T>(work: (tx: Transaction) => Promise<T>) => inContext(() => inTx(work));
  await ensureCatalogueTemplates(world.app, inTx);
  const created = await uow((tx) =>
    world.app.commands.createNotification(tx, {
      actor: CONSUMER,
      recipientUserId: recipient,
      notificationType: 'WORK_COMPLETED',
      channel: 'IN_APP',
      relatedRecordId: newId(),
      sourceEventId: newId(),
    }),
  );
  const id = created.aggregateId;
  if (stage === 'CREATED') return { id, recipient };
  await uow((tx) =>
    world.app.commands.queueNotification(tx, {
      actor: CONSUMER,
      operationId: newId(),
      notificationId: id,
    }),
  );
  if (stage === 'QUEUED') return { id, recipient };
  if (stage === 'DELIVERED') {
    await inContext(() =>
      world.app.deliverInApp({ actor: SENDER, operationId: newId(), notificationId: id }),
    );
    return { id, recipient };
  }
  const sent = await uow((tx) =>
    world.app.commands.sendMessage(tx, { actor: SENDER, operationId: newId(), notificationId: id }),
  );
  const attemptId = sent.data.delivery_attempt_id;
  if (stage === 'SENT') return { id, recipient, ...(attemptId === undefined ? {} : { attemptId }) };
  await uow((tx) =>
    world.app.commands.recordDeliveryStatus(tx, {
      actor: SENDER,
      operationId: newId(),
      notificationId: id,
      deliveryAttemptId: attemptId,
      outcome: 'FAILED_TRANSIENT',
    }),
  );
  if (stage === 'FAILED') return { id, recipient };
  await inContext(() =>
    world.app.retryDelivery.decideFailed({
      actor: RETRIER,
      operationId: newId(),
      notificationId: id,
      retryPolicy: SETTINGS.retry.retryPolicy,
    }),
  );
  return { id, recipient };
}

export const stateOf = async (
  inTx: <T>(work: (tx: Transaction) => Promise<T>) => Promise<T>,
  id: string,
): Promise<string | undefined> =>
  (await inContext(() => inTx((tx) => notificationRepository.loadNotification(tx, id))))?.state;

/** A refusal as a comparable string: an AppError's code, or the error's class and message. */
export function describeRefusal(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) return String(error.code);
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/** What a promise refused with (`describeRefusal`), or `NOT REFUSED`. */
export async function refusedWith(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return describeRefusal(error);
  }
  return 'NOT REFUSED';
}
