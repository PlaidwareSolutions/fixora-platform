import { CONTROL_ORIGIN } from './ports.js';

/**
 * Fixtures of the unstubbed payment journey (FIX-HO-013 H-3): the payment provider behind Commerce is
 * the scripted fake of `e2e-payments.ts`, driven here through the control server. The journey's only
 * other stand-in is the provider's card form in the browser (`card-form-stand-in.ts`). No card, no
 * Stripe and no money.
 */
type NextAnswer =
  | {
      readonly answer:
        | 'payee'
        | 'customer'
        | 'hold-declined'
        | 'hold-unknown'
        | 'raise-unknown'
        | 'new-hold-declined';
    }
  /** A hold in place of the earlier one: another card, or after a raise that was declined. */
  | { readonly answer: 'new-hold'; readonly amount_minor: number }
  | { readonly answer: 'card-form'; readonly account: string }
  | { readonly answer: 'hold'; readonly amount_minor: number }
  | { readonly answer: 'raise'; readonly hold: string; readonly amount_minor: number }
  | { readonly answer: 'raise-declined'; readonly hold: string };

/** Sets what the provider answers to the next call; resolves to the reference it will carry. */
export async function answerNextPayment(next: NextAnswer): Promise<string> {
  const response = await fetch(`${CONTROL_ORIGIN}/payments/answer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(next),
  });
  if (!response.ok) throw new Error(`control /payments/answer: ${String(response.status)}`);
  return ((await response.json()) as { reference: string }).reference;
}

interface Asked {
  readonly holds: readonly { readonly amount_minor: string; readonly method: string }[];
  readonly raises: readonly { readonly amount_minor: string; readonly hold: string }[];
  readonly new_holds: readonly {
    readonly amount_minor: string;
    readonly instead_of: string;
    readonly method: string | null;
  }[];
}

async function asked(): Promise<Asked> {
  const response = await fetch(`${CONTROL_ORIGIN}/payments/holds`);
  if (!response.ok) throw new Error(`control /payments/holds: ${String(response.status)}`);
  return (await response.json()) as Asked;
}

/** What the provider was asked to hold on this card, each call once. */
export const holdsAsked = async (method: string): Promise<readonly string[]> =>
  (await asked()).holds.filter((one) => one.method === method).map((one) => one.amount_minor);

/** The new totals the provider was asked to raise this hold to, each call once. */
export const raisesAsked = async (hold: string): Promise<readonly string[]> =>
  (await asked()).raises.filter((one) => one.hold === hold).map((one) => one.amount_minor);

/** The new holds the provider was asked for in place of this one, with the card that was entered for each. */
export const newHoldsAsked = async (
  hold: string,
): Promise<readonly { readonly amount: string; readonly method: string | null }[]> =>
  (await asked()).new_holds
    .filter((one) => one.instead_of === hold)
    .map((one) => ({ amount: one.amount_minor, method: one.method }));
