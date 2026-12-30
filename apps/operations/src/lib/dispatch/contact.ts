import type { DispatchRequestResponse } from '@fixora/api-client';

import { type ReasonOption, isListed } from '../reason-codes';

/**
 * The tries to reach the customer of a request that waits for a person, and the close they allow
 * (G-FUL-002-1, Q7a, on the screen). The codes and the reading of the tries are Marketplace
 * Fulfillment's (`homeowner-contact.ts`); `contact.contract.test.ts` holds this copy to that source.
 * It grants nothing: the server reads its own tries again before it closes anything.
 */
export type CustomerContact = NonNullable<DispatchRequestResponse['homeowner_contacts']>[number];

const option = <C extends string>(code: C, label: string) => Object.freeze({ code, label });

export const CONTACT_CHANNELS = Object.freeze([
  option('PHONE', 'Phone call'),
  option('TEXT_MESSAGE', 'Text message'),
  option('EMAIL', 'Email'),
]);

export const CONTACT_OUTCOMES = Object.freeze([
  option('NOT_REACHED', 'Not reached'),
  option('ASKED_TO_CLOSE', 'Reached: they asked Fixora to close the request'),
  option('WANTS_TO_GO_ON', 'Reached: they still want the work'),
]);

export type ContactChannel = (typeof CONTACT_CHANNELS)[number]['code'];
export type ContactOutcome = (typeof CONTACT_OUTCOMES)[number]['code'];

/** The one reason this screen closes a request for. */
export const CLOSE_REASON = 'HOMEOWNER_ASKED';

export const isChannel = (value: string): value is ContactChannel =>
  isListed(CONTACT_CHANNELS, value);
export const isOutcome = (value: string): value is ContactOutcome =>
  isListed(CONTACT_OUTCOMES, value);

/** A code without words of its own (a later addition) is shown as it is, never hidden. */
export const contactLabel = (options: readonly ReasonOption[], code: string): string =>
  options.find((o) => o.code === code)?.label ?? code;

/**
 * What the customer said the last time staff reached them. A later try without an answer does not
 * take it back. `unread`: the server did not send the tries, which is not the same as none.
 */
export type CustomerWish = 'asked_to_close' | 'wants_to_go_on' | 'not_reached_yet' | 'unread';

export function customerWish(contacts: readonly CustomerContact[] | undefined): CustomerWish {
  if (contacts === undefined) return 'unread';
  const last = contacts.findLast((c) => c.outcome !== 'NOT_REACHED')?.outcome;
  if (last === undefined) return 'not_reached_yet';
  if (last === 'ASKED_TO_CLOSE') return 'asked_to_close';
  return last === 'WANTS_TO_GO_ON' ? 'wants_to_go_on' : 'unread';
}
