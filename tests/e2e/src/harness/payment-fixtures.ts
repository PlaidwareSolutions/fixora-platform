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
        | 'payee-unavailable'
        | 'payee-unknown'
        | 'payee-finished'
        | 'setup-page'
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
  | { readonly answer: 'raise-declined'; readonly hold: string }
  // FIX-VS-007 Part 2a: the charge, the refund and the payout
  | { readonly answer: 'charge' | 'refund' | 'payout'; readonly amount_minor: number }
  | { readonly answer: 'charge-unknown' | 'payout-declined' }
  /** The provider's own record of a charge: a new one, or `charge`, with the card fee it kept. */
  | {
      readonly answer: 'charge-record';
      readonly amount_minor: number;
      readonly charge?: string;
      readonly card_fee_minor?: number;
    };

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

async function post(path: string, body: unknown): Promise<Response> {
  const response = await fetch(`${CONTROL_ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`control ${path}: ${String(response.status)}`);
  return response;
}

/** FIX-VS-007 Part 2a: FIXTURE versions of the fee, the refund and the payout release rule (test values). */
export async function activateCommerceFixtures(): Promise<void> {
  await post('/commerce/policies', {});
}
export async function retireCommerceFixtures(): Promise<void> {
  await post('/commerce/policies/retire', {});
}

/** FIX-VS-007 Part 2a: Commerce's consumers of the worker, fed in process by the outbox dispatcher. */
export async function setCommerceConsumers(on: boolean): Promise<void> {
  await post('/commerce/consumers', { on });
}

/** FIX-VS-007 Part 2a: one run of a payout job of the worker, for the schedule nobody waits for here. */
export async function runPayoutJob(
  job: 'create-payouts' | 'evaluate-payouts',
): Promise<Readonly<Record<string, number>>> {
  const response = await post('/commerce/jobs/run', { job });
  return ((await response.json()) as { outcomes: Record<string, number> }).outcomes;
}

/** FIX-VS-007 Part 2a: the provider reports the last payout as paid, signed, on the real webhook route. */
export async function reportPayoutPaid(reference: string): Promise<void> {
  await post('/payments/report', { reference });
}

/** FIX-VS-007 Part 2a: the amounts of every charge, refund and payout the provider was sent, in order. */
export async function moneySent(): Promise<
  Readonly<Record<'charges' | 'refunds' | 'payouts', readonly string[]>>
> {
  const response = await fetch(`${CONTROL_ORIGIN}/payments/sent`);
  if (!response.ok) throw new Error(`control /payments/sent: ${String(response.status)}`);
  const sent = (await response.json()) as Record<string, { amount_minor: string }[]>;
  const amounts = (of: string) => (sent[of] ?? []).map((one) => one.amount_minor);
  return {
    charges: amounts('charges'),
    refunds: amounts('refunds'),
    payouts: amounts('payouts'),
  };
}
