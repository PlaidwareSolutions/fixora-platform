import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { readPaymentCall } from '@fixora/platform-payments';

import type { ProviderCallIntent } from '../../domain/aggregates/model.js';
import {
  COMMERCE_INTENT_NOT_FOUND,
  COMMERCE_RECONCILIATION_NOT_APPLICABLE,
} from '../../domain/errors/commerce-application-errors.js';
import { COMMERCE_PAYMENT_NOT_FOUND } from '../../domain/errors/commerce-errors.js';
import { toPaymentDto } from '../queries/dto.js';
import { readPaymentFacts } from '../queries/facts.js';
import { applyResult, openReconciliation } from './advance.js';
import type { PaymentCommandData } from './payment-commands.js';
import {
  type CommandResult,
  type CommerceRuntime,
  auditPayment,
  notParticipant,
  observed,
  organizationsOf,
  personActor,
  readId,
  requestInvalid,
  requireExpectedVersion,
  requireProviders,
  userActor,
} from './runtime.js';

/**
 * `ReconcilePayment` for the payment's own provider calls (FIX-COM-002 plan D-6; ADR-0019 PC-5,
 * PC-5a option B; OD-W6-08 option A, OD-W6-25 option A). Staff only, with two factors within 15
 * minutes (the route). Nobody sets a state by hand: a person either asks for the provider's own
 * record to be read (`READ`, after the commit), or confirms a fact that a read established
 * (`CONFIRM`), which the FIX-COM-003 rules then apply with that person as the confirmer.
 */
export const RECONCILE_ACTIONS = Object.freeze(['READ', 'CONFIRM'] as const);
export type ReconcileAction = (typeof RECONCILE_ACTIONS)[number];

export interface ReconcilePaymentInput {
  readonly actor: unknown;
  readonly paymentId: unknown;
  readonly operationId: unknown;
  readonly action: unknown;
  readonly reason: unknown;
  readonly expectedVersion?: unknown;
}

const notApplicable = (reason: string): AppError =>
  new AppError(COMMERCE_RECONCILIATION_NOT_APPLICABLE, { details: { reason } });

const MAX_REASON_LENGTH = 500;

function reasonText(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value.length > MAX_REASON_LENGTH ||
    /\p{Cc}/u.test(value)
  ) {
    throw requestInvalid(['reason']);
  }
  return value;
}

async function intentOf(
  runtime: CommerceRuntime,
  tx: Transaction,
  paymentId: string,
  operationId: string,
): Promise<ProviderCallIntent> {
  // review M2: FOR UPDATE, so a CONFIRM and an advance decide the item one after the other
  const intent = await runtime.intents.lockIntent(tx, operationId);
  if (intent?.paymentId !== paymentId) throw new AppError(COMMERCE_INTENT_NOT_FOUND);
  if (intent.resolution !== null) throw notApplicable('RESOLVED');
  return intent;
}

export async function reconcilePaymentCommand(
  runtime: CommerceRuntime,
  tx: Transaction,
  input: ReconcilePaymentInput,
): Promise<CommandResult<PaymentCommandData>> {
  const name = 'ReconcilePayment';
  const actor = userActor(input.actor, name);
  const paymentId = readId(input.paymentId, 'payment_id');
  return observed(runtime, name, paymentId, async () => {
    const operationId = readId(input.operationId, 'operation_id');
    const action = input.action;
    if (action !== 'READ' && action !== 'CONFIRM') throw requestInvalid(['action']);
    const reason = reasonText(input.reason);
    requireProviders(runtime);
    const payment = await runtime.payments.loadPayment(tx, paymentId);
    if (payment === undefined) throw new AppError(COMMERCE_PAYMENT_NOT_FOUND);
    requireExpectedVersion(payment.version, input.expectedVersion);
    const intent = await intentOf(runtime, tx, paymentId, operationId);

    if (action === 'READ') {
      await auditPayment(runtime, tx, {
        actor,
        action: 'payment.reconcile.read',
        before: payment,
        after: payment,
        reason,
        extra: { operation_id: operationId },
      });
      const facts = await readPaymentFacts(runtime, tx, paymentId);
      return Object.freeze({
        outcome: 'unchanged' as const,
        aggregateId: paymentId,
        data: Object.freeze({
          payment: toPaymentDto(facts),
          request: Object.freeze({ operation_id: operationId, status: 'WAITING' as const }),
        }),
        followUp: Object.freeze({ operationId, read: true }),
      });
    }

    // CONFIRM: PC-5a option B. The recorded result, replayed from the call record (PC-8)
    const result = await readPaymentCall(tx, operationId);
    if (result === undefined) throw notApplicable('NOTHING_TO_CONFIRM');
    if (result.status === 'UNKNOWN') throw notApplicable('OPEN');
    if (result.status !== 'SUCCEEDED' && result.status !== 'DECLINED') {
      throw notApplicable('NOTHING_TO_CONFIRM');
    }
    const fact = result.fact;
    if (fact?.needsConfirmation !== true) throw notApplicable('NOTHING_TO_CONFIRM');
    // a webhook-settled fact needs its recorded event as the source (Part 2, FIX-COM-004)
    if (fact.origin.kind !== 'PROVIDER_READ') throw notApplicable('NOT_A_READ');
    // the confirmer is Fixora staff (the route), never the payer (the rule) and never a member of
    // the company being paid (FIX-COM-006 third review Maj4), read before the first write
    if (actor.userId === payment.payerUserId) throw notParticipant();
    const organizations = await organizationsOf(runtime, actor.userId);
    if (organizations.includes(payment.payeeOrganizationId)) throw notParticipant();
    let item = intent;
    if (intent.reconciliationItemId === null) {
      await openReconciliation(runtime, tx, intent, 'CONFIRMATION_REQUIRED', {
        resolve: false,
        actor: personActor(actor),
      });
      const linked = await runtime.intents.loadIntent(tx, operationId);
      if (linked === undefined) throw new Error('ReconcilePayment: the intent vanished');
      item = linked;
    }
    const itemId = item.reconciliationItemId;
    if (itemId === null) throw new Error('ReconcilePayment: no reconciliation item to resolve');
    const applied = await applyResult(
      runtime,
      tx,
      item,
      result,
      {
        source: { kind: 'RECONCILIATION', reconciliationItemId: itemId },
        confirmer: { kind: 'PERSON', userId: actor.userId },
      },
      { actor: personActor(actor) },
    );
    const after = await runtime.payments.loadPayment(tx, paymentId);
    if (after === undefined) throw new Error('ReconcilePayment: the payment vanished');
    await auditPayment(runtime, tx, {
      actor,
      action: 'payment.reconcile.confirm',
      before: payment,
      after,
      reason,
      extra: {
        operation_id: operationId,
        reconciliation_item_id: itemId,
        confirmed_by_user_id: actor.userId,
        result: applied.kind,
      },
    });
    const facts = await readPaymentFacts(runtime, tx, paymentId);
    return Object.freeze({
      outcome: applied.kind === 'APPLIED' ? ('changed' as const) : ('unchanged' as const),
      aggregateId: paymentId,
      // APPLIED, ALREADY_APPLIED, or RECONCILIATION when the rules refused the confirmed fact
      data: Object.freeze({ payment: toPaymentDto(facts), result: applied.kind }),
    });
  });
}
