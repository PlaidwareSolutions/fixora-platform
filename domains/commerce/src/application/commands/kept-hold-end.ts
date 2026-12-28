import type { Transaction } from '@fixora/platform-database';

import type { KeptHoldStatus, ProviderCallIntent } from '../../domain/aggregates/model.js';
import type { CommerceRuntime } from './runtime.js';

/** The item that says that Fixora did not free the hold of an ended job (G-COM-004-1). */
export const KEPT_HOLD_ITEM = 'HOLD_NOT_RELEASED';

/**
 * Something else came first, for example the ordinary charge of completed work: a proposal that waits for
 * its second person ends. Under the payment's lock.
 */
export async function overtakeProposal(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
): Promise<void> {
  const decisions = await runtime.keptHolds.listDecisions(tx, paymentId);
  const open = decisions.find((d) => d.status === 'PROPOSED');
  if (open === undefined) return;
  await runtime.keptHolds.endDecision(tx, open.id, 'OVERTAKEN', runtime.clock());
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
