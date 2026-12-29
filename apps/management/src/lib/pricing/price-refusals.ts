import type { RefusalCopy } from '../commands/refusals';
import {
  type PolicyRefusal,
  type PolicyRefusalId,
  type ScopeReason,
  policyCopy,
} from '../policies/refusals';

/**
 * What a refusal means on the price list (FIX-MGMT-008, acceptance 8): the policy screens speak of
 * versions and scopes, this page of prices, trades and places, and each text ends with the next step.
 * An id with no words here keeps the shared ones, which speak of no version.
 */
const NOTHING = 'Nothing was changed.';
const ENTER_AGAIN =
  'Next: open "Throw this price away", then enter the price again with "Set a price" or "Change the price".';

const READ_AGAIN: RefusalCopy = Object.freeze({
  title: 'Somebody else changed this price first',
  body: `${NOTHING} The list was read again. Next: look at the row, then take the step it shows now.`,
});

const PRICE_COPY: Readonly<Partial<Record<PolicyRefusal['id'], RefusalCopy>>> = Object.freeze({
  conflict: READ_AGAIN,
  transition_invalid: READ_AGAIN,
  immutable: READ_AGAIN,
  version_not_found: {
    title: 'That price was not found',
    body: `${NOTHING} The list was read again. Next: choose the row again.`,
  },
  not_found: {
    title: 'That price was not found',
    body: `${NOTHING} The list was read again. Next: choose the row again.`,
  },
  separation_required: {
    title: 'You entered this price, so you cannot approve it',
    body: `${NOTHING} Next: ask another administrator to open this page and approve it.`,
  },
  test_values: {
    title: 'The live service does not accept example prices',
    body: `${NOTHING} This price is marked (Placeholder), so it can be used for testing only. Next: open "Throw this price away" here, and try it in the test service. A real price has to be approved by the owners first.`,
  },
  scope_conflict: {
    title: 'Another price already covers some of the same jobs',
    body: `${NOTHING} Fixora could not tell which of the two prices counts. Next: find the other one in the list, either the same trade in another place, or "Every trade". Stop using it first, or throw this one away.`,
  },
  values_invalid: {
    title: 'This amount cannot be used as a lowest price',
    body: `${NOTHING} A lowest price is more than $0, in dollars. ${ENTER_AGAIN}`,
  },
  window_invalid: {
    title: 'The time this price was to start has passed',
    body: `${NOTHING} ${ENTER_AGAIN}`,
  },
  forbidden: {
    title: 'You may not do this step',
    body: `${NOTHING} Next: ask an administrator who may do it to open this page.`,
  },
  actor_not_permitted: {
    title: 'You may not do this step',
    body: `${NOTHING} Next: ask an administrator who may do it to open this page.`,
  },
  reason_required: {
    title: 'The reason was not accepted',
    body: `${NOTHING} Next: write why in plain words, at most 1,000 characters, and send it again.`,
  },
  request_invalid: {
    title: 'The price was not accepted',
    body: 'Nothing was saved. What you typed is kept. Next: check the amount, the place and the start, and send it again.',
  },
  scope_invalid: {
    title: 'A price cannot be set for that place',
    body: 'Nothing was saved. What you typed is kept. Next: choose another place under "Where it counts".',
  },
  not_declared: {
    title: 'Lowest prices are not switched on in this service',
    body: `${NOTHING} Next: contact your administrator with the reference below.`,
  },
  source_unavailable: {
    title: 'Fixora could not check this just now',
    body: `${NOTHING} What you typed is kept. Next: try again in a moment.`,
  },
  write_rejected: {
    title: 'The price could not be saved',
    body: `${NOTHING} Next: try once more. If it keeps happening, contact your administrator with the reference below.`,
  },
} satisfies Partial<Record<PolicyRefusalId | PolicyRefusal['id'], RefusalCopy>>);

export const priceCopy = (id: PolicyRefusal['id']): RefusalCopy => PRICE_COPY[id] ?? policyCopy(id);

export const priceRefusalCopy = ({ id }: PolicyRefusal): RefusalCopy => priceCopy(id);

/** Why a place was refused, at the field. */
export const placeProblem = (reason: ScopeReason | undefined): string =>
  reason === 'unknown-node'
    ? 'This trade or place is no longer offered. Choose another place, or read the prices again.'
    : 'Fixora did not accept this place. Choose another one.';
