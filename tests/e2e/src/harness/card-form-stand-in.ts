import type { Page } from '@playwright/test';

/**
 * Imported by path, never exported from `index.ts`: it answers requests to the card provider's address
 * in the browser, and a cross-app exit journey (`vs-*.spec.ts`) may reach nothing that does
 * (`scripts/exit-journey-no-mock.test.mjs`).
 */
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
