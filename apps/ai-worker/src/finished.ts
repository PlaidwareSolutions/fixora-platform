import type { AiWorkerDelivery } from '@fixora/domain-diagnosis-ai/application';
import type { Transaction } from '@fixora/platform-database';
import { type ProcessedEvent, consumeOnce, isEventProcessed } from '@fixora/platform-idempotency';

/**
 * The finished marker of a delivery (G-OPS-004-7): the durable record that the AI worker's half of an
 * event has ended. The main worker's redispatch sweep reads it, so a job Redis lost is sent again and
 * a finished one never is. It is written once the work has ended, so a stop before it repeats the
 * delivery, which resumes from the stored state and changes nothing that is done.
 */
export async function markFinished(
  tx: Transaction,
  delivery: AiWorkerDelivery,
  event: ProcessedEvent,
): Promise<void> {
  await consumeOnce(tx, { consumer: delivery.name, event }, () => Promise.resolve());
}

/** Whether an earlier job already finished this delivery: nothing is run again for it. */
export function isFinished(
  database: { transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> },
  delivery: AiWorkerDelivery,
  event: ProcessedEvent,
): Promise<boolean> {
  return database.transaction((tx) => isEventProcessed(tx, { consumer: delivery.name, event }));
}
