import type { Transaction } from '@fixora/platform-database';

import type {
  ItemSettlement,
  Payment,
  ProviderCallIntent,
  ReconciliationItem,
} from '../../domain/aggregates/model.js';
import {
  type ItemRequest,
  evidenceOfItem,
  evidenceOfReport,
  meaningOfUnmatched,
} from '../commands/alert-settlement.js';
import type { PayoutRuntime } from '../commands/payout-commands.js';
import { twoNeededToClose } from '../commands/payout-outcome.js';
import type { CommerceRuntime } from '../commands/runtime.js';
import { type ItemStatementDto, isStanding, toStatementDto } from '../commands/settle-item.js';

/** An open item that two people end (FIX-COM-005 box 4), for the page of staff. */
export interface OutsideSettlementDto {
  /** What one person stated. `stands` is false when something changed since: another statement takes its place. */
  readonly statement: (ItemStatementDto & { readonly stands: boolean }) | null;
}

/** What the rule about who closes an item needs, on the page as in the command. */
export type AlertViewRuntime = PayoutRuntime;

async function toOutside(
  runtime: CommerceRuntime,
  tx: Transaction,
  statement: ItemSettlement | undefined,
  evidence: () => Promise<string>,
): Promise<OutsideSettlementDto> {
  if (statement === undefined) return Object.freeze({ statement: null });
  // without the port nobody could confirm it, so the page does not say that it stands
  const stands =
    runtime.staffStanding !== undefined &&
    (await isStanding(runtime, tx, statement, await evidence()));
  return Object.freeze({ statement: Object.freeze({ ...toStatementDto(statement), stands }) });
}

/** The open items of a payment that one person cannot close, by the item's id. */
export async function outsideOfPaymentItems(
  runtime: AlertViewRuntime,
  tx: Transaction,
  payment: Payment,
  intents: readonly ProviderCallIntent[],
  items: readonly ReconciliationItem[],
): Promise<ReadonlyMap<string, OutsideSettlementDto>> {
  const open = items.filter((item) => item.status === 'OPEN');
  const found = new Map<string, OutsideSettlementDto>();
  if (open.length === 0) return found;
  const waiting = await runtime.settlements.waiting(
    tx,
    open.map((item) => item.id),
  );
  for (const item of open) {
    const operationId =
      intents.find((intent) => intent.reconciliationItemId === item.id)?.operationId ??
      (await runtime.reconciliation.operationOfItem(tx, item.id));
    const request = intents.find((intent) => intent.operationId === operationId);
    const release =
      operationId === undefined || request !== undefined
        ? undefined
        : await runtime.releaseIntents.loadReleaseIntent(tx, operationId);
    const payout =
      release === undefined
        ? undefined
        : await runtime.payoutRecords.loadPayout(tx, release.payoutId);
    const about: ItemRequest = { payment, request, release, payout };
    const meaning = await twoNeededToClose(runtime, tx, item, about);
    if (meaning === null) continue;
    found.set(
      item.id,
      await toOutside(runtime, tx, waiting.get(item.id), () =>
        evidenceOfItem(runtime, tx, item, meaning, about),
      ),
    );
  }
  return found;
}

/** The same for listed items that no payment has. */
export async function outsideOfUnmatched(
  runtime: CommerceRuntime,
  tx: Transaction,
  items: readonly ReconciliationItem[],
  waiting: ReadonlyMap<string, ItemSettlement>,
): Promise<ReadonlyMap<string, OutsideSettlementDto>> {
  const found = new Map<string, OutsideSettlementDto>();
  for (const { id, kind } of items) {
    if (meaningOfUnmatched(kind) === null) continue;
    found.set(
      id,
      await toOutside(runtime, tx, waiting.get(id), () => evidenceOfReport(runtime, tx, id)),
    );
  }
  return found;
}
