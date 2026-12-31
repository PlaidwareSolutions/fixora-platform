import type { Transaction } from '@fixora/platform-database';

import type { CommerceRuntime } from './runtime.js';

/** Asking the provider moves no money and says nothing about what became of it. Everything else is a part in it. */
const ONLY_ASKS: ReadonlySet<unknown> = new Set(['READ']);

/**
 * Runs a command of a person about one request, and keeps who confirmed what became of it, or sent it once more
 * (FIX-COM-005 box 4, AL-3). It is the act that is kept, whichever item was open and whatever was confirmed: that the
 * money moved, that it did not, or for which amount. Whoever did that never confirms an alert about the same money.
 * Written in the command's own transaction, so a refused step leaves nothing.
 */
export async function keepConfirmer<T>(
  runtime: Pick<CommerceRuntime, 'settlements' | 'clock'>,
  tx: Transaction,
  input: { readonly action: unknown; readonly operationId: unknown; readonly userId: string },
  work: () => Promise<T>,
): Promise<T> {
  const done = await work();
  if (!ONLY_ASKS.has(input.action)) {
    await runtime.settlements.recordConfirmer(tx, {
      // the command has read it as an id
      operationId: input.operationId as string,
      confirmedByUserId: input.userId,
      confirmedAt: runtime.clock(),
    });
  }
  return done;
}
