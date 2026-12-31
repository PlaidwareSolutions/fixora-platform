import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  ITEM_FINDINGS,
  type ItemFinding,
  type ItemSettlement,
  type PayeeOnboardingIntentRepository,
  type ReconciliationItem,
} from '../../domain/aggregates/model.js';
import { COMMERCE_RECONCILIATION_ITEM_NOT_FOUND } from '../../domain/errors/commerce-errors.js';
import { type AlertCase, type SettlementStep, notApplicable } from './alert-settlement.js';
import type { CustomerReferenceRuntime } from './held-asks.js';
import type { PayoutRuntime } from './payout-commands.js';
import { reasonText } from './reason-text.js';
import { closeItemOfPayment } from './reconcile.js';
import {
  type CommandResult,
  type CommerceRuntime,
  type UserActor,
  observed,
  portUnavailable,
  readId,
  requestInvalid,
  requireExpectedVersion,
  userActor,
} from './runtime.js';
import { closeUnmatchedItem } from './unmatched-items.js';

/**
 * `SettleReconciliationItemOutside` (FIX-COM-005 box 4, recommended option taken under the part-owner's standing
 * instruction, test money): an alert that money may be in the wrong place, which nothing in Fixora settles, ends in
 * two steps by two people.
 *
 * - `STATE`: one person says, in fixed words and with a reason, what was found and done at the provider.
 * - `CONFIRM`: ANOTHER person confirms that statement, and the item is closed. That person may name the finding on the
 *   screen, and another one than was stated is refused (`FINDING_NOT_AS_SEEN`). Refused when anything about the case
 *   changed since (`STATEMENT_VOID`: news, a new finding, or whoever stated it is no longer staff), and for a person
 *   who asked for the money the alert is about or recorded what became of it (`OWN_ACT`). So at least one of the two
 *   had no part in it; the first one may have, because that person often knows best what happened.
 * - `WITHDRAW`: only the person who stated it. A void statement needs none: another one takes its place.
 *
 * It changes no amount and no state of a payment or a payout, and lifts nothing: every refusal of the ordinary close
 * comes first, and what a rule holds back stays held. Both people judged a doubt, so neither moves this money next
 * where another person is asked for. Staff, two factors within 15 minutes (the route); never the payer, never a member of
 * the company being paid. `expected_version` is the item's version.
 */
export const SETTLEMENT_ACTIONS = Object.freeze(['STATE', 'CONFIRM', 'WITHDRAW'] as const);
export type SettlementAction = (typeof SETTLEMENT_ACTIONS)[number];

export interface SettleItemOutsideInput {
  readonly actor: unknown;
  readonly reconciliationItemId: unknown;
  readonly action: unknown;
  /** STATE: what was found. CONFIRM: what this person has on the screen, compared when it is sent. */
  readonly finding?: unknown;
  /** CONFIRM and WITHDRAW: the statement that this person has in front of them. */
  readonly statementId?: unknown;
  readonly reason: unknown;
  readonly expectedVersion?: unknown;
}

export interface ItemStatementDto {
  readonly id: string;
  readonly finding: ItemFinding;
  readonly stated_at: string;
}

export interface SettleItemOutsideData {
  readonly reconciliation_item: {
    readonly id: string;
    readonly kind: string;
    readonly status: string;
    readonly resolved_at: string | null;
    readonly version: number;
    /** The statement that waits for another person; `null` when none does. */
    readonly statement: ItemStatementDto | null;
  };
}

export const toStatementDto = (
  statement: Pick<ItemSettlement, 'id' | 'finding' | 'statedAt'>,
): ItemStatementDto =>
  Object.freeze({
    id: statement.id,
    finding: statement.finding,
    stated_at: statement.statedAt.toISOString(),
  });

type Runtime = CustomerReferenceRuntime &
  PayoutRuntime & { readonly onboardingIntents: PayeeOnboardingIntentRepository };

interface Request {
  readonly actor: UserActor;
  readonly itemId: string;
  readonly reason: string;
}

/** Whether what a colleague stated still stands: nothing changed since, and that person is still staff. */
export async function isStanding(
  runtime: Pick<CommerceRuntime, 'staffStanding'>,
  tx: Transaction,
  statement: ItemSettlement,
  evidence: string,
): Promise<boolean> {
  if (statement.evidence !== evidence) return false;
  if (runtime.staffStanding === undefined) throw portUnavailable();
  return runtime.staffStanding.maySettleAlerts(tx, statement.statedByUserId);
}

const waitingFor = async (
  runtime: Pick<CommerceRuntime, 'settlements'>,
  tx: Transaction,
  itemId: string,
): Promise<ItemSettlement | undefined> =>
  (await runtime.settlements.waiting(tx, [itemId])).get(itemId);

async function auditStep(
  runtime: CommerceRuntime,
  tx: Transaction,
  { actor, reason }: Request,
  item: ReconciliationItem,
  statement: Pick<ItemSettlement, 'id' | 'finding' | 'statedByUserId'>,
  step: { readonly action: string; readonly before: string; readonly after: string },
): Promise<void> {
  await runtime.audit(tx, {
    actor: { type: 'user', id: actor.userId },
    action: step.action,
    resource: { type: 'reconciliation_item', id: item.id },
    reason,
    before: { statement: step.before, version: item.version },
    after: {
      statement: step.after,
      version: item.version,
      reconciliation_kind: item.kind,
      settlement_id: statement.id,
      settled_outside: statement.finding,
      stated_by_user_id: statement.statedByUserId,
    },
  });
}

const stateStep =
  (
    runtime: CommerceRuntime,
    request: Request,
    finding: ItemFinding,
    stated: (statement: ItemStatementDto) => void,
  ): SettlementStep =>
  async (tx, { item, evidence }: AlertCase) => {
    const { actor } = request;
    const earlier = await waitingFor(runtime, tx, item.id);
    const at = runtime.clock();
    if (earlier !== undefined) {
      if (await isStanding(runtime, tx, earlier, evidence)) throw notApplicable('ALREADY_STATED');
      await runtime.settlements.end(tx, earlier.id, { status: 'VOID', at });
    }
    const statement = {
      id: runtime.newId(),
      reconciliationItemId: item.id,
      finding,
      evidence,
      statedByUserId: actor.userId,
      statedAt: at,
    };
    await runtime.settlements.record(tx, statement);
    await auditStep(runtime, tx, request, item, statement, {
      action: 'payment.reconciliation-item.state-outside',
      before: earlier === undefined ? 'NONE' : 'VOID',
      after: 'STATED',
    });
    stated(toStatementDto(statement));
    return undefined;
  };

const confirmStep =
  (
    runtime: CommerceRuntime,
    { actor }: Request,
    statementId: string,
    seen: ItemFinding | undefined,
  ): SettlementStep =>
  async (tx, { item, evidence, operationId }: AlertCase) => {
    const statement = await waitingFor(runtime, tx, item.id);
    if (statement?.id !== statementId) throw notApplicable('STATEMENT_REPLACED');
    if (statement.statedByUserId === actor.userId) throw notApplicable('SECOND_PERSON_NEEDED');
    if (seen !== undefined && seen !== statement.finding) {
      throw notApplicable('FINDING_NOT_AS_SEEN');
    }
    if (!(await isStanding(runtime, tx, statement, evidence))) {
      throw notApplicable('STATEMENT_VOID');
    }
    const actors = operationId === null ? [] : await runtime.settlements.actorsOf(tx, operationId);
    if (actors.includes(actor.userId)) throw notApplicable('OWN_ACT');
    const ended = await runtime.settlements.end(tx, statement.id, {
      status: 'CONFIRMED',
      confirmedByUserId: actor.userId,
      at: runtime.clock(),
    });
    if (!ended) throw notApplicable('STATEMENT_REPLACED');
    return statement;
  };

/** Taking a statement back changes nothing about the item, so nothing about the payment can stand in the way. */
async function withdraw(
  runtime: CommerceRuntime,
  tx: Transaction,
  request: Request,
  item: ReconciliationItem,
  statementId: string,
): Promise<void> {
  await runtime.settlements.lockItem(tx, item.id);
  const statement = await waitingFor(runtime, tx, item.id);
  if (statement?.id !== statementId) throw notApplicable('STATEMENT_REPLACED');
  if (statement.statedByUserId !== request.actor.userId) throw notApplicable('NOT_YOUR_STATEMENT');
  await runtime.settlements.end(tx, statement.id, { status: 'WITHDRAWN', at: runtime.clock() });
  await auditStep(runtime, tx, request, item, statement, {
    action: 'payment.reconciliation-item.withdraw-outside',
    before: 'STATED',
    after: 'WITHDRAWN',
  });
}

export async function settleItemOutsideCommand(
  runtime: Runtime,
  tx: Transaction,
  input: SettleItemOutsideInput,
): Promise<CommandResult<SettleItemOutsideData>> {
  const name = 'SettleReconciliationItemOutside';
  const actor = userActor(input.actor, name);
  const itemId = readId(input.reconciliationItemId, 'reconciliation_item_id');
  return observed(runtime, name, itemId, async () => {
    const action = SETTLEMENT_ACTIONS.find((known) => known === input.action);
    if (action === undefined) throw requestInvalid(['action']);
    const finding = ITEM_FINDINGS.find((known) => known === input.finding);
    const isMissing = action === 'STATE' && input.finding === undefined;
    const isUnasked = action === 'WITHDRAW' && input.finding !== undefined;
    const isUnknown = input.finding !== undefined && finding === undefined;
    if (isMissing || isUnasked || isUnknown) throw requestInvalid(['finding']);
    if (action === 'STATE' && input.statementId !== undefined)
      throw requestInvalid(['statement_id']);
    const request: Request = { actor, itemId, reason: reasonText(input.reason) };
    const item = await runtime.reconciliation.loadReconciliationItem(tx, itemId);
    if (item === undefined) throw new AppError(COMMERCE_RECONCILIATION_ITEM_NOT_FOUND);
    const waits: { statement: ItemStatementDto | null } = { statement: null };
    let after = item;
    if (action === 'WITHDRAW') {
      requireExpectedVersion(item.version, input.expectedVersion);
      await withdraw(runtime, tx, request, item, readId(input.statementId, 'statement_id'));
    } else {
      const step =
        action === 'STATE' && finding !== undefined
          ? stateStep(runtime, request, finding, (one) => {
              waits.statement = one;
            })
          : confirmStep(runtime, request, readId(input.statementId, 'statement_id'), finding);
      const closing = { ...request, expectedVersion: input.expectedVersion, step };
      after =
        item.paymentId === null
          ? await closeUnmatchedItem(runtime, tx, closing)
          : await closeItemOfPayment(runtime, tx, { ...closing, name, paymentId: item.paymentId });
    }
    return Object.freeze({
      outcome: 'changed' as const,
      aggregateId: item.id,
      data: Object.freeze({
        reconciliation_item: Object.freeze({
          id: after.id,
          kind: after.kind,
          status: after.status,
          resolved_at: after.resolvedAt?.toISOString() ?? null,
          version: after.version,
          statement: waits.statement,
        }),
      }),
    });
  });
}
