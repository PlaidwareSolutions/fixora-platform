import type { ApiFailure } from '@fixora/api-client';

import {
  BASE_REFUSAL_COPY,
  type BaseRefusalId,
  type Mapped,
  type Refusal,
  type RefusalCopy,
  refusalWith,
} from '../commands/refusals';

/**
 * The Marketplace Supply codes the trade and skill routes answer (FIX-MGMT-003 D-6; the routes'
 * `x-fixora-error-codes`, held to this table by `refusals.test.ts`). Everything else is the base
 * mapping, which denies by default; `AUTH_RECENT_SIGN_IN_REQUIRED` is the base `step_up`.
 */

export type TradeRefusalId =
  'code_exists' | 'reference_unknown' | 'reference_retired' | 'request_invalid' | 'write_rejected';

export type TradeRefusal = Refusal<TradeRefusalId>;

export const TRADE_CODES: Readonly<Record<string, Mapped<TradeRefusalId>>> = Object.freeze({
  // a code that exists (create) or a concurrent write (any command): nothing was written; read again
  SUPPLY_WRITE_CONFLICT: { id: 'code_exists', effect: 'refetch' },
  SUPPLY_REFERENCE_UNKNOWN: { id: 'reference_unknown', effect: 'refetch' },
  SUPPLY_REFERENCE_RETIRED: { id: 'reference_retired', effect: 'refetch' },
  SUPPLY_REQUEST_INVALID: { id: 'request_invalid', effect: 'keep' },
  SUPPLY_WRITE_REJECTED: { id: 'write_rejected', effect: 'keep' },
});

export const tradeRefusalOf = (failure: ApiFailure): TradeRefusal =>
  refusalWith(TRADE_CODES, failure);

const OWN_COPY: Readonly<Record<TradeRefusalId, RefusalCopy>> = Object.freeze({
  code_exists: {
    title: 'That code exists already, or the list changed meanwhile',
    body: 'Nothing was written. The trades were read again: check the list as it is now before trying again.',
  },
  reference_unknown: {
    title: 'That trade or skill was not found',
    body: 'Nothing was written. The trades were read again.',
  },
  reference_retired: {
    title: 'That trade is retired',
    body: 'A retired trade takes no new skills. Nothing was written. The trades were read again.',
  },
  request_invalid: {
    title: 'The server did not accept the code',
    body: 'Check the code: capital letters, digits and underscores, a letter first. What you typed is kept. Nothing was written.',
  },
  write_rejected: {
    title: 'The change could not be saved',
    body: 'Nothing was written. Read the page again and try once more; if it keeps happening, contact your administrator with the reference below.',
  },
});

export function tradeCopy(id: TradeRefusalId | BaseRefusalId): RefusalCopy {
  return (
    (OWN_COPY as Readonly<Record<string, RefusalCopy>>)[id] ??
    BASE_REFUSAL_COPY[id as BaseRefusalId]
  );
}
