import { ownQueueLabel } from './filters';

/**
 * The names of the queues this tab has read, by the id in their address. A page is told to a screen
 * reader at the moment of the move, before its own read answers, so its name must be known by then.
 * It holds the queue's key only (platform data, the same for everybody); nothing decides by it.
 */
const keys = new Map<string, string>();

export function rememberQueues(
  queues: readonly { readonly id: string; readonly queue_key: string }[],
): void {
  for (const queue of queues) keys.set(queue.id, queue.queue_key);
}

/** The queue's name in this app's own words; nothing for a queue not read yet or a key unknown here. */
export function knownQueueLabel(queueId: string): string | undefined {
  const key = keys.get(queueId);
  return key === undefined ? undefined : ownQueueLabel(key);
}
