import type { KeptHoldOptionsResponse, StaffPaymentResponse } from '@fixora/api-client';

import { amountText } from './money';

/**
 * The staff decision about a kept hold (FIX-COM-005): the job ended after work was started and before it was
 * completed, so Fixora neither frees nor charges the hold by itself. Whether anything may be decided is the
 * server's answer (`getKeptHoldOptions`); this module only knows when to ask it, and gives the words.
 */
export type KeptHoldDecision = StaffPaymentResponse['kept_hold_decisions'][number];
export type WorkRecord = KeptHoldOptionsResponse['records'][number];
export type ChargedFor = NonNullable<KeptHoldDecision['charge']>['charged_for'];

/** The item that stays open until somebody decided. */
const KEPT_ITEM = 'HOLD_NOT_RELEASED';

export const isHoldKept = (payment: StaffPaymentResponse): boolean =>
  payment.reconciliation_items.some((item) => item.kind === KEPT_ITEM && item.status === 'OPEN');

export const CHARGED_FOR: Readonly<Record<ChargedFor, string>> = Object.freeze({
  WORK: 'work done',
  MATERIALS: 'materials used',
  WORK_AND_MATERIALS: 'work done and materials used',
});

const PHOTO: Readonly<Record<string, string>> = Object.freeze({
  BEFORE: 'Photo before the work',
  AFTER: 'Photo after the work',
  SCOPE_CHANGE: 'Photo for a change to the work',
  COMPLETION: 'Photo of the finished work',
});

/** One record of the job, with the technician's own words for a part. */
export function recordInWords(
  record: Pick<WorkRecord, 'kind' | 'recorded_at' | 'label'>,
  at: (instant: string) => string,
): string {
  const { kind, label } = record;
  const name =
    kind === 'VISIT'
      ? 'Visit: the technician arrived'
      : kind === 'MATERIAL'
        ? `Material: ${label ?? 'no name'}`
        : (PHOTO[label ?? ''] ?? 'Photo');
  return `${name}, ${at(record.recorded_at)}`;
}

/** The record a proposal names, or that it cannot be shown any more. */
export function evidenceInWords(
  records: readonly WorkRecord[],
  evidence: { readonly kind: string; readonly id: string },
  at: (instant: string) => string,
): string {
  const record = records.find((r) => r.kind === evidence.kind && r.id === evidence.id);
  return record === undefined
    ? 'A record of the job that cannot be shown now'
    : recordInWords(record, at);
}

const ENDED: Readonly<Partial<Record<KeptHoldDecision['status'], string>>> = Object.freeze({
  WITHDRAWN: 'It was taken back',
  OVERTAKEN: 'It was not carried out: the work was completed first',
  NOT_CHARGED: 'It took nothing',
});

/** One decision in words. Never "charged": that is the payment's own record of the charge. */
export function decisionInWords(decision: KeptHoldDecision): string {
  const { charge, outcome, status } = decision;
  const ended = ENDED[status];
  const what =
    outcome === 'RELEASE' || charge === null
      ? 'A person decided to free the whole hold without a charge.'
      : status === 'PROPOSED'
        ? `A charge of ${amountText(charge.amount)} for ${CHARGED_FOR[charge.charged_for]} was proposed. It waits for a second person.`
        : status === 'DECIDED'
          ? `Staff decided to charge ${amountText(charge.amount)} for ${CHARGED_FOR[charge.charged_for]}.`
          : `A charge of ${amountText(charge.amount)} for ${CHARGED_FOR[charge.charged_for]} was proposed.`;
  return ended === undefined ? what : `${what} ${ended}.`;
}
