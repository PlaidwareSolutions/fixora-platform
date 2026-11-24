import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-COM-001';

/**
 * The stable errors of the Commerce repositories (FIX-COM-001 decision D-19). Messages are fixed
 * text and no error carries `details` that could hold an id, an amount or a provider reference. A
 * stale save is `VERSION_CONFLICT` of `@fixora/platform-database` (409, `details.current_version`),
 * not a domain code. FIX-COM-002 lists these in the API contract.
 */

export const COMMERCE_PAYMENT_NOT_FOUND = defineError({
  code: 'COMMERCE_PAYMENT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The payment was not found.',
  owner: OWNER,
});

export const COMMERCE_PAYOUT_NOT_FOUND = defineError({
  code: 'COMMERCE_PAYOUT_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The payout was not found.',
  owner: OWNER,
});

export const COMMERCE_RECONCILIATION_ITEM_NOT_FOUND = defineError({
  code: 'COMMERCE_RECONCILIATION_ITEM_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The reconciliation item was not found.',
  owner: OWNER,
});

export const COMMERCE_REFUND_NOT_FOUND = defineError({
  code: 'COMMERCE_REFUND_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The refund was not found.',
  owner: OWNER,
});

export const COMMERCE_DISPUTE_NOT_FOUND = defineError({
  code: 'COMMERCE_DISPUTE_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The dispute was not found.',
  owner: OWNER,
});

/**
 * A write met a record that already holds the place it names: an authorization number already
 * taken, a second fee or payee share for a capture, a second payout for a payee share, a provider
 * event or dispute recorded twice, a provider reference already used or already written, a
 * completed refund, a resolved dispute or item, a second profile reference, or a retried create.
 * The caller re-reads and decides; nothing was written.
 */
export const COMMERCE_WRITE_CONFLICT = defineError({
  code: 'COMMERCE_WRITE_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The commerce record conflicts with one that already exists.',
  owner: OWNER,
});

/**
 * PostgreSQL refused a commerce write that no repository outcome expects: a CHECK (an amount out of
 * range, an unsupported currency, a fee not rounded down, a share that is not the rest), NOT NULL,
 * a foreign key (a currency differing from the payment's) or a guard trigger. The FIX-DATA-003 error
 * stays on `cause` with its constraint name for server-side diagnosis; the unit of work rolls back.
 */
export const COMMERCE_WRITE_REJECTED = defineError({
  code: 'COMMERCE_WRITE_REJECTED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'A commerce record could not be written.',
  owner: OWNER,
});

export const COMMERCE_ERRORS = Object.freeze([
  COMMERCE_PAYMENT_NOT_FOUND,
  COMMERCE_PAYOUT_NOT_FOUND,
  COMMERCE_RECONCILIATION_ITEM_NOT_FOUND,
  COMMERCE_REFUND_NOT_FOUND,
  COMMERCE_DISPUTE_NOT_FOUND,
  COMMERCE_WRITE_CONFLICT,
  COMMERCE_WRITE_REJECTED,
]);
