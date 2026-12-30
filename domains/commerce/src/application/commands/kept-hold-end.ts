import type { Transaction } from '@fixora/platform-database';

import type { KeptHoldStatus, ProviderCallIntent } from '../../domain/aggregates/model.js';
import type { CommerceRuntime } from './runtime.js';

/** The item that says that Fixora did not free the hold of an ended job (G-COM-004-1). */
export const KEPT_HOLD_ITEM = 'HOLD_NOT_RELEASED';

/**
 * The ordinary charge of completed work is asked for, so what staff decided about the hold is over: a
 * proposal that waits for its second person was overtaken, and a decided charge took nothing, or the ordinary
 * one could not follow it. Under the payment's lock.
 */
export async function endOpenDecision(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  /** The decision that was carried out: it stands. */
  carriedOut: string | null = null,
): Promise<void> {
  const decisions = await runtime.keptHolds.listDecisions(tx, paymentId);
  const open = decisions.find((d) => d.status === 'PROPOSED' || d.status === 'DECIDED');
  if (open === undefined || open.id === carriedOut) return;
  const end = open.status === 'PROPOSED' ? 'OVERTAKEN' : 'NOT_CHARGED';
  await runtime.keptHolds.endDecision(tx, open.id, end, runtime.clock());
}

/** The decision that a request carried out ends with the request. */
export async function endDecisionOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  intent: ProviderCallIntent,
  status: Extract<KeptHoldStatus, 'OVERTAKEN' | 'NOT_CHARGED'>,
): Promise<void> {
  if (intent.keptHoldDecisionId === null) return;
  await runtime.keptHolds.endDecision(tx, intent.keptHoldDecisionId, status, runtime.clock());
}
