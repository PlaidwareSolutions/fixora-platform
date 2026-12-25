import type { Page } from '@playwright/test';

import { CONTROL_ORIGIN } from './ports.js';

/**
 * Fixtures of the unstubbed payment journey (FIX-HO-013 H-3). Two things are stand-ins, and nothing
 * else is: the payment provider behind Commerce (the scripted fake of `e2e-payments.ts`, driven here
 * through the control server) and the provider's card form in the browser (`cardFormStandIn`). No
 * card, no Stripe and no money.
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

const LIBRARY = 'https://js.stripe.com/v3/';

export interface CardFormStandIn {
  /** The card the form hands back from now on (an opaque reference, never a card number). */
  use(method: string): void;
  /** What the page opened the form with, in order. */
  opened(): Promise<readonly { key: string; account: string | null; handle: string }[]>;
}

/**
 * A STAND-IN for the card provider's browser form, served at the provider's address so that no
 * request leaves the machine. It draws no card field and hands back the reference a spec chose. It
 * proves how the page uses the form, not how the real form behaves.
 */
export async function cardFormStandIn(page: Page, first: string): Promise<CardFormStandIn> {
  let method = first;
  await page.exposeFunction('__standInMethod', () => method);
  await page.route(`${LIBRARY}**`, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/javascript',
      body: `
        window.__standInOpened = [];
        window.Stripe = function (key, options) {
          return {
            elements: function (config) {
              window.__standInOpened.push({
                key: key,
                account: options ? options.stripeAccount : null,
                handle: config.clientSecret,
              });
              return {
                create: function () {
                  var marker = document.createElement('p');
                  marker.textContent = 'Card provider fields (stand-in)';
                  return {
                    mount: function (container) { container.appendChild(marker); },
                    destroy: function () { marker.remove(); },
                  };
                },
                submit: function () { return Promise.resolve({}); },
              };
            },
            confirmSetup: function () {
              return window.__standInMethod().then(function (chosen) {
                return { setupIntent: { status: 'succeeded', payment_method: chosen } };
              });
            },
          };
        };`,
    }),
  );
  return {
    use(next) {
      method = next;
    },
    opened: () =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __standInOpened: { key: string; account: string | null; handle: string }[];
            }
          ).__standInOpened,
      ),
  };
}
