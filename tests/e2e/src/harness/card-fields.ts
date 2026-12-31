import type { Page } from '@playwright/test';

/**
 * A STAND-IN for the card provider's browser library (FIX-VS-007 Part 2a), put on the page before its own
 * scripts run, as `idp.ts` does for the identity provider's. The homeowner app finds the library there and
 * asks the provider's address for nothing, so no request is intercepted and none of Fixora's API is
 * answered here. It draws no card field and hands back the opaque reference a spec chose. It proves how
 * the page uses the form, not how the real form behaves. `card-form-stand-in.ts` is the same form served
 * at the provider's address, for the specs that also prove the loading.
 */
export async function cardFields(page: Page, method: string): Promise<void> {
  await page.addInitScript((chosen: string) => {
    const element = () => {
      const marker = document.createElement('p');
      marker.textContent = 'Card provider fields (stand-in)';
      return {
        mount: (container: HTMLElement) => {
          container.append(marker);
        },
        destroy: () => {
          marker.remove();
        },
      };
    };
    Object.assign(window, {
      Stripe: () => ({
        elements: () => ({ create: element, submit: () => Promise.resolve({}) }),
        confirmSetup: () =>
          Promise.resolve({ setupIntent: { status: 'succeeded', payment_method: chosen } }),
      }),
    });
  }, method);
}
