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
 * What a refusal of the business setting routes means on this page (FIX-MGMT-008 Part 2), each with the
 * next step. The codes are held to the contract by `refusals.test.ts`. No server prose is shown.
 */
export type ConfigRefusalId =
  | 'request_invalid'
  | 'value_invalid'
  | 'reason_required'
  | 'not_declared'
  | 'change_not_found'
  | 'already_open'
  | 'second_person'
  | 'step_not_allowed'
  | 'placeholder_not_permitted'
  | 'drafter_ineligible'
  | 'decider_ineligible';

export type ConfigRefusal = Refusal<ConfigRefusalId>;

export const CONFIG_CODES: Readonly<Record<string, Mapped<ConfigRefusalId>>> = Object.freeze({
  BUSINESS_SETTING_REQUEST_INVALID: { id: 'request_invalid', effect: 'keep' },
  BUSINESS_SETTING_VALUE_INVALID: { id: 'value_invalid', effect: 'keep' },
  BUSINESS_SETTING_REASON_REQUIRED: { id: 'reason_required', effect: 'keep' },
  BUSINESS_SETTING_NOT_DECLARED: { id: 'not_declared', effect: 'refetch' },
  BUSINESS_SETTING_CHANGE_NOT_FOUND: { id: 'change_not_found', effect: 'refetch' },
  BUSINESS_SETTING_CHANGE_ALREADY_OPEN: { id: 'already_open', effect: 'refetch' },
  BUSINESS_SETTING_SECOND_PERSON_REQUIRED: { id: 'second_person', effect: 'keep' },
  BUSINESS_SETTING_TRANSITION_NOT_ALLOWED: { id: 'step_not_allowed', effect: 'refetch' },
  BUSINESS_SETTING_PLACEHOLDER_NOT_PERMITTED: { id: 'placeholder_not_permitted', effect: 'keep' },
  BUSINESS_SETTING_DRAFTER_INELIGIBLE: { id: 'drafter_ineligible', effect: 'keep' },
  BUSINESS_SETTING_DECIDER_INELIGIBLE: { id: 'decider_ineligible', effect: 'keep' },
});

export const configRefusalOf = (failure: ApiFailure): ConfigRefusal =>
  refusalWith(CONFIG_CODES, failure);

const COPY: Readonly<Partial<Record<ConfigRefusalId | BaseRefusalId, RefusalCopy>>> = Object.freeze(
  {
    conflict: {
      title: 'Somebody else changed this first',
      body: 'Nothing was changed. The page was read again. Next: look at the contact, then take the step it shows now.',
    },
    request_invalid: {
      title: 'The contact was not accepted',
      body: 'Nothing was saved. What you typed is kept. Next: check each field and send it again.',
    },
    value_invalid: {
      title: 'This contact cannot be used',
      body: 'Nothing was changed. An example needs a number from 555-0100 to 555-0199, an address that ends in .example, and one short line of hours. Next: correct the field, or throw this contact away and enter it again.',
    },
    reason_required: {
      title: 'The reason was not accepted',
      body: 'Nothing was changed. Next: write why in plain words, at most 1,000 characters, and send it again.',
    },
    not_declared: {
      title: 'The support contact is not switched on in this service',
      body: 'Nothing was changed. Next: contact your administrator with the reference below.',
    },
    change_not_found: {
      title: 'That contact was not found',
      body: 'Nothing was changed. The page was read again. Next: look at what it shows now.',
    },
    already_open: {
      title: 'A new contact is already on its way',
      body: 'Nothing was changed. The page was read again. Next: finish that one, or throw it away first.',
    },
    second_person: {
      title: 'You wrote this contact, so you cannot approve it',
      body: 'Nothing was changed. Next: ask another administrator to open this page and approve it.',
    },
    step_not_allowed: {
      title: 'This step is not possible any more',
      body: 'Nothing was changed. The page was read again. Next: take the step it shows now.',
    },
    placeholder_not_permitted: {
      title: 'The live service does not accept example contacts',
      body: 'Nothing was changed. This contact is marked (Placeholder), so it can be used for testing only. Next: throw it away here, and try it in the test service. A real contact has to be approved by the owners first.',
    },
    drafter_ineligible: {
      title: 'The person who wrote this contact may no longer do so',
      body: 'Nothing was changed. Next: throw it away, and enter the contact again.',
    },
    decider_ineligible: {
      title: 'You may no longer do this step',
      body: 'Nothing was changed. Next: ask an administrator who may do it to open this page.',
    },
  },
);

export const configCopy = (id: ConfigRefusal['id']): RefusalCopy =>
  COPY[id] ?? BASE_REFUSAL_COPY[id as BaseRefusalId];

export const configRefusalCopy = ({ id }: ConfigRefusal): RefusalCopy => configCopy(id);
