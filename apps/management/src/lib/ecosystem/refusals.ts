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
 * The Ecosystem codes the partner and integration routes this screen calls answer (FIX-MGMT-009
 * D-12; the routes' `x-fixora-error-codes`, held to this table by `refusals.test.ts`). The code is
 * read, never the message. Everything else is the base mapping, which denies by default;
 * `AUTH_RECENT_SIGN_IN_REQUIRED` is the base `step_up` (every Ecosystem mutation is a power action,
 * FIX-ECO-002 D-3).
 */

export type EcosystemRefusalId =
  | 'write_conflict'
  | 'write_rejected'
  | 'request_mismatch'
  | 'request_invalid'
  | 'record_missing'
  | 'item_resolved'
  | 'state_moved'
  | 'precondition'
  | 'credential_required'
  | 'credential_unresolvable'
  | 'adapter_missing'
  | 'endpoint_refused'
  | 'endpoint_in_use'
  | 'delivery_not_permitted';

export type EcosystemRefusal = Refusal<EcosystemRefusalId>;

export const ECOSYSTEM_CODES: Readonly<Record<string, Mapped<EcosystemRefusalId>>> = Object.freeze({
  ECOSYSTEM_WRITE_CONFLICT: { id: 'write_conflict', effect: 'refetch' },
  ECOSYSTEM_WRITE_REJECTED: { id: 'write_rejected', effect: 'keep' },
  INTEGRATION_IDEMPOTENCY_MISMATCH: { id: 'request_mismatch', effect: 'keep' },
  INTEGRATION_REQUEST_INVALID: { id: 'request_invalid', effect: 'keep' },
  ECOSYSTEM_PARTNER_NOT_FOUND: { id: 'record_missing', effect: 'refetch' },
  ECOSYSTEM_INTEGRATION_NOT_FOUND: { id: 'record_missing', effect: 'refetch' },
  ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND: { id: 'record_missing', effect: 'refetch' },
  ECOSYSTEM_ATTENTION_ITEM_NOT_FOUND: { id: 'record_missing', effect: 'refetch' },
  ECOSYSTEM_CREDENTIAL_REFERENCE_NOT_FOUND: { id: 'record_missing', effect: 'refetch' },
  INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND: { id: 'record_missing', effect: 'refetch' },
  ECOSYSTEM_ATTENTION_ITEM_RESOLVED: { id: 'item_resolved', effect: 'refetch' },
  ECOSYSTEM_INVALID_STATE_TRANSITION: { id: 'state_moved', effect: 'refetch' },
  ECOSYSTEM_PRECONDITION_NOT_MET: { id: 'precondition', effect: 'refetch' },
  INTEGRATION_CREDENTIAL_REQUIRED: { id: 'credential_required', effect: 'keep' },
  INTEGRATION_CREDENTIAL_UNRESOLVABLE: { id: 'credential_unresolvable', effect: 'keep' },
  INTEGRATION_ADAPTER_NOT_COMPOSED: { id: 'adapter_missing', effect: 'keep' },
  INTEGRATION_ENDPOINT_REFUSED: { id: 'endpoint_refused', effect: 'keep' },
  INTEGRATION_ENDPOINT_IN_USE: { id: 'endpoint_in_use', effect: 'keep' },
  // FIX-MGMT-009 Part 2: the test delivery's integration stopped operating, or the partner's
  // WEBHOOK_TEST entitlement is not current: the page is read again to show which
  ECOSYSTEM_DELIVERY_NOT_PERMITTED: { id: 'delivery_not_permitted', effect: 'refetch' },
});

export const ecosystemRefusalOf = (failure: ApiFailure): EcosystemRefusal =>
  refusalWith(ECOSYSTEM_CODES, failure);

const OWN_COPY: Readonly<Record<EcosystemRefusalId, RefusalCopy>> = Object.freeze({
  write_conflict: {
    title: 'That exists already, or it changed meanwhile',
    body: 'Nothing was written. The page was read again: check it as it is now before trying again.',
  },
  write_rejected: {
    title: 'The change could not be saved',
    body: 'Nothing was written. Read the page again and try once more; if it keeps happening, contact your administrator with the reference below.',
  },
  request_mismatch: {
    title: 'This request could not be sent safely',
    body: 'The same request was sent before with different values. Change what you sent, or read the page again.',
  },
  request_invalid: {
    title: 'The server did not accept what was sent',
    body: 'Check the fields against the hints. What you typed is kept. Nothing was written.',
  },
  record_missing: {
    title: 'That record was not found',
    body: 'It may have been changed by someone else. Nothing was written. The page was read again.',
  },
  item_resolved: {
    title: 'That item was resolved already',
    body: 'Someone resolved it meanwhile. Nothing was written. The page was read again.',
  },
  state_moved: {
    title: 'The integration is not in a state that allows this',
    body: 'Its state may have changed meanwhile. Nothing was written. The page was read again: check its state now.',
  },
  precondition: {
    title: 'The integration is not ready for this',
    body: 'For activation, the last connection test must have passed; for a retest, it must not have. Nothing was written. The page was read again.',
  },
  credential_required: {
    title: 'A credential reference is needed',
    body: 'Configuring or testing needs a credential reference for each purpose, and on an active integration a change may not leave a purpose without one: add the new reference in the same change as retiring the old. Nothing was written.',
  },
  credential_unresolvable: {
    title: 'A credential reference does not resolve',
    body: 'The server could not find the variable a reference names in this environment. Check the variable name with the engineer who set it. Nothing was written.',
  },
  adapter_missing: {
    title: 'This integration has no adapter in this environment',
    body: 'The server has no adapter for this integration label here, so it cannot be tested or synchronised. Nothing was written.',
  },
  endpoint_refused: {
    title: 'The server refused this address (INTEGRATION_ENDPOINT_REFUSED)',
    body: 'Its destination guard does not allow deliveries to this address. Nothing was written. What you typed is kept.',
  },
  endpoint_in_use: {
    title: 'That endpoint is in use (INTEGRATION_ENDPOINT_IN_USE)',
    body: 'An unretired signing reference still names it, or it is retired. Nothing was written.',
  },
  delivery_not_permitted: {
    title: 'A test delivery is not permitted now',
    body: 'The integration must be active or degraded, and the partner must hold a current WEBHOOK_TEST entitlement. Nothing was queued. The page was read again: check both.',
  },
});

/** `write_conflict` after an earlier try without a clear answer: that try may be what wrote it. */
const CONFLICT_AFTER_TRY: RefusalCopy = Object.freeze({
  title: OWN_COPY.write_conflict.title,
  body: 'This try wrote nothing. An earlier try had no clear answer and may have written it. The page was read again: check it as it is now before trying again.',
});

/** The copy of a command's refusal. */
export const ecosystemRefusalCopy = ({ id, earlierSettled }: EcosystemRefusal): RefusalCopy =>
  id === 'write_conflict' && earlierSettled === true ? CONFLICT_AFTER_TRY : ecosystemCopy(id);

export function ecosystemCopy(id: EcosystemRefusalId | BaseRefusalId): RefusalCopy {
  return (
    (OWN_COPY as Readonly<Record<string, RefusalCopy>>)[id] ??
    BASE_REFUSAL_COPY[id as BaseRefusalId]
  );
}
