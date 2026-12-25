import { CONTROL_ORIGIN } from './ports.js';

/**
 * Fixtures of the unstubbed payment journey (FIX-HO-013 H-3): the payment provider behind Commerce is
 * the scripted fake of `e2e-payments.ts`, driven here through the control server. The journey's only
 * other stand-in is the provider's card form in the browser (`card-form-stand-in.ts`). No card, no
 * Stripe and no money.
 */
type NextAnswer =
  | { readonly answer: 'payee' | 'customer' | 'hold-declined' | 'hold-unknown' }
  | { readonly answer: 'card-form'; readonly account: string }
  | { readonly answer: 'hold'; readonly amount_minor: number };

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

/** What the provider was asked to hold on this card, each call once. */
export async function holdsAsked(method: string): Promise<readonly string[]> {
  const response = await fetch(`${CONTROL_ORIGIN}/payments/holds`);
  if (!response.ok) throw new Error(`control /payments/holds: ${String(response.status)}`);
  const { holds } = (await response.json()) as {
    holds: { amount_minor: string; method: string }[];
  };
  return holds.filter((one) => one.method === method).map((one) => one.amount_minor);
}
