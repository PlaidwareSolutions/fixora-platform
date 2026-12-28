import { type ApiResult, type ClientState, classifyFailure } from '@fixora/api-client';

/**
 * Whether a failed read means the server does not show this to the person (any more): what an earlier
 * answer said then leaves the page. An outage, a timeout or an expired session is not a refusal.
 */
export const isReadRefusal = (state: ClientState): boolean =>
  state === 'forbidden' || isAccountRefusal(state);

/**
 * Whether the refusal is of the person's account, not of one thing they asked for. Whichever read of a
 * screen hears it, it holds for all of them: nothing any of them said earlier stays on the page.
 */
export const isAccountRefusal = (state: ClientState): boolean =>
  state === 'not_registered' || state === 'account_restricted';

/** The account refusal a failed answer states, if it states one. */
export function accountRefusalOf(
  answer: ApiResult<unknown>,
): { readonly state: ClientState; readonly reference: string } | undefined {
  if (answer.ok) return undefined;
  const state = classifyFailure(answer.failure);
  return isAccountRefusal(state) ? { state, reference: answer.failure.correlationId } : undefined;
}

/**
 * For reads that run side by side. A refusal of the account ends every round asked so far: an answer
 * of one of them that lands later is not shown. Only a round asked after it can be.
 */
export interface Rounds {
  /** A new round of reads; its number goes with its answers. */
  begin(): number;
  /** The account was refused. */
  refuse(): void;
  isRefused(round: number): boolean;
}

export function createRounds(): Rounds {
  let last = 0;
  let refused = 0;
  return Object.freeze({
    begin: () => (last += 1),
    refuse: () => {
      refused = last;
    },
    isRefused: (round: number) => round <= refused,
  });
}
