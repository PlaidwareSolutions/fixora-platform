import { type ApiFailure, type ClientState, classifyFailure } from '@fixora/api-client';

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

/** An account refusal: its state, and the support reference of the answer that said it. */
export interface AccountRefusal {
  readonly state: ClientState;
  readonly reference: string;
}

/** The account refusal a failed answer states, if it states one: a read's answer or a send's. */
export function accountRefusalOf(
  answer: { readonly ok: true } | { readonly ok: false; readonly failure: ApiFailure },
): AccountRefusal | undefined {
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

/**
 * Whether a send's settled answer says only that the account is refused. It was given before the
 * command was looked at, so it says nothing of an earlier try of the same key, which may have been
 * taken: the send stays unresolved and its key is kept. (Every other `failed` answer is about the send.)
 */
export const saysOnlyAccount = (settled: { readonly kind: string }): boolean =>
  settled.kind === 'failed' && 'state' in settled && isAccountRefusal(settled.state as ClientState);
