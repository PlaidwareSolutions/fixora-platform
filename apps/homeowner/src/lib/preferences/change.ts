import type { ApiClient, ApiResult, CommandOutcome, Intent } from '@fixora/api-client';

import { type PressOutcome, answersEarlierPress } from '../onboarding-property/press';
import type { ViewState } from '../../components/state-view';
import { stateToSay } from '../commands';
import { type ChangeAnswer, parseChangeAnswer } from './read';

/**
 * One preference change (FIX-HO-017 Part 2, plan D-21): the one module that calls
 * `updateCommunicationPreference`. It sends the value the person confirmed for the choice the server
 * listed and turns the server's answer into what the page says. It decides nothing: whether the
 * change is accepted is the server's (`can_enable` offered it; the command decides again).
 */
export interface Change {
  readonly channel: string;
  readonly topic: string;
  /** The value confirmed. */
  readonly enabled: boolean;
}

/** One intent per choice (the step) and per value confirmed (the payload). */
export const changeStep = (change: Change): string =>
  `preference:${change.channel}:${change.topic}`;
export const changePayload = (change: Change): string => (change.enabled ? 'on' : 'off');

export function changeBody(change: Change): { readonly enabled: boolean } {
  return Object.freeze({ enabled: change.enabled });
}

export function sendChange(
  api: Pick<ApiClient, 'call'>,
  change: Change,
  intent: Intent,
): Promise<ApiResult<unknown>> {
  return api.call('updateCommunicationPreference', {
    params: { channel: change.channel, topic: change.topic },
    body: changeBody(change),
    idempotencyKey: intent.idempotencyKey,
    correlationId: intent.correlationId,
  });
}

export type ChangeResult =
  /** The server's answer for this choice (its 200). */
  | { readonly kind: 'recorded'; readonly answer: ChangeAnswer }
  /** A 409 or a reused key: nothing was recorded from this confirm; the page re-reads. */
  | { readonly kind: 'conflict' }
  /** The server refused switching on (marketing consent missing): nothing changed; re-read. */
  | { readonly kind: 'refused' }
  /** A 200 that does not name this choice or cannot be read: re-read, claim nothing. */
  | { readonly kind: 'unreadable' }
  /** Only the answer of an earlier try was repeated: re-read, claim nothing, send nothing more. */
  | { readonly kind: 'unconfirmed' }
  | {
      readonly kind: 'failed';
      readonly state: ViewState;
      readonly reference?: string;
      /** A success was answered earlier in this press: what is shown may be out of date. */
      readonly answered?: true;
    };

const MARKETING_CONSENT_REQUIRED = 'IDENTITY_MARKETING_CONSENT_REQUIRED';

export function settleChange(outcome: CommandOutcome<unknown>, change: Change): ChangeResult {
  if (outcome.ok) {
    if (outcome.replayed) return { kind: 'unconfirmed' };
    const answer = parseChangeAnswer(outcome.data, change);
    return answer === undefined ? { kind: 'unreadable' } : { kind: 'recorded', answer };
  }
  if (outcome.state === 'conflict' || outcome.state === 'key_reused') return { kind: 'conflict' };
  if (outcome.failure.kind === 'api' && outcome.failure.code === MARKETING_CONSENT_REQUIRED) {
    return { kind: 'refused' };
  }
  return { kind: 'failed', state: stateToSay(outcome), reference: outcome.failure.correlationId };
}

/**
 * One confirmed change. A kept key can only bring back the answer to an EARLIER press, and the choice
 * may have moved since: then nothing of this press was carried out and it is sent once more with a new
 * key. A replay that may tell of a try of this same press is never followed by another send: a choice
 * changed on another device in between (an opt-out) stays as it is.
 */
export async function pressChange(
  press: () => Promise<PressOutcome<unknown>>,
  change: Change,
): Promise<ChangeResult> {
  const first = await press();
  if (!answersEarlierPress(first)) return settleChange(first, change);
  const result = settleChange(await press(), change);
  return result.kind === 'failed' ? { ...result, answered: true } : result;
}

/** Whether the page must read the choices again after this result (D-21): any success answered. */
export const rereads = (result: ChangeResult): boolean =>
  result.kind !== 'failed' || result.answered === true;
