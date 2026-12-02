import { describe, expect, it } from 'vitest';

import { schema, validate } from '../property-dashboard/contract-schema.test-support';
import { loadedAsPaymentPage } from './document';
import {
  type LibraryHost,
  type ProviderEntry,
  PROVIDER_LIBRARY,
  createFieldsOpener,
  entryOfferFor,
  fallbackKindFor,
  fixtureReference,
  isMethodReference,
  paymentEntryOrigins,
  readEntryAnswer,
} from './entry';
import { addressWithoutReturn, isProviderReturn } from './provider-return';

describe('FIX-HO-013 D-6: the card entry port', () => {
  it('P2-2: production offers no card entry; development and staging ask the server', () => {
    expect(entryOfferFor('development')).toBe('ask');
    expect(entryOfferFor('staging')).toBe('ask');
    expect(entryOfferFor('production')).toBe('unavailable');
  });

  it('the fixture is the fallback in development only; staging and production have no fake provider', () => {
    expect(fallbackKindFor('development')).toBe('fixture');
    expect(fallbackKindFor('staging')).toBe('unavailable');
    expect(fallbackKindFor('production')).toBe('unavailable');
  });

  it('the fixture reference is opaque, fits the contract and is never shaped like a card number', () => {
    const reference = fixtureReference(() => '0b7f6a4e-3c1d-4e2f-9a8b-7c6d5e4f3a2b');
    expect(reference).toBe('fixture-method-0b7f6a4e-3c1d-4e2f-9a8b-7c6d5e4f3a2b');
    expect(isMethodReference(reference)).toBe(true);
    expect(/\d{13,19}/.test(reference.replace(/-/g, ''))).toBe(false);
  });

  it('AC-5: a card-number-shaped value is never a method reference the app would send', () => {
    for (const value of [
      '4242424242424242',
      '4242 4242 4242 4242',
      '4242-4242-4242-4242',
      '',
      ' x',
    ])
      expect(isMethodReference(value), value).toBe(false);
    expect(isMethodReference('pm_1Abc')).toBe(true);
  });
});

describe('FIX-HO-013 D-7, rule 1: a provider return is a refetch, never a result', () => {
  it('any query is a return; its values are never read, and the address keeps the path alone', () => {
    expect(isProviderReturn('?redirect_status=succeeded&payment_intent=pi_1')).toBe(true);
    expect(isProviderReturn('?redirect_status=failed')).toBe(true);
    expect(isProviderReturn('')).toBe(false);
    expect(isProviderReturn('?')).toBe(false);
    expect(addressWithoutReturn('/service/x/payment')).toBe('/service/x/payment');
  });

  it('the module takes the query as one opaque string and returns only booleans and the path', () => {
    // the return's words decide nothing: success and failure answers are the same signal
    expect(isProviderReturn('?redirect_status=succeeded')).toBe(
      isProviderReturn('?redirect_status=failed'),
    );
  });
});

const PAYMENT = '55555555-5555-4555-8555-555555555555';
const NOW = Date.parse('2026-12-02T10:00:00.000Z');
const answer = (entry: Record<string, unknown> = {}, payment = PAYMENT) => ({
  payment_id: payment,
  provider: 'stripe',
  entry: {
    kind: 'PROVIDER_HOSTED_FIELDS',
    handle: 'seti_1_secret_test',
    provider_account: 'acct_payee',
    client_key: 'pk_test_browser',
    url: null,
    valid_until: '2026-12-02T10:30:00.000Z',
    ...entry,
  },
});

describe("FIX-HO-013 Part 2, P2-2, P2-4: reading the server's card entry", () => {
  it('the fixture answer is the contract shape (PaymentEntryResponse)', () => {
    expect(validate(schema('PaymentEntryResponse'), answer())).toEqual([]);
    expect(
      validate(
        schema('PaymentEntryResponse'),
        answer({
          handle: null,
          provider_account: null,
          client_key: null,
          url: 'https://x.example/c',
        }),
      ),
    ).toEqual([]);
  });

  it('hosted fields with a public browser key and a validity ahead are opened, with exactly four values', () => {
    expect(readEntryAnswer(answer(), PAYMENT, NOW)).toEqual({
      kind: 'provider',
      entry: {
        handle: 'seti_1_secret_test',
        clientKey: 'pk_test_browser',
        account: 'acct_payee',
        validUntil: Date.parse('2026-12-02T10:30:00.000Z'),
      },
    });
    expect(readEntryAnswer(answer({ provider_account: null }), PAYMENT, NOW)).toMatchObject({
      entry: { account: null },
    });
  });

  it('nothing else is opened: another payment, a hosted page, no key, a secret-shaped key, an expired or unreadable answer', () => {
    const unusable = { kind: 'unusable' };
    const other = '66666666-6666-4666-8666-666666666666';
    expect(readEntryAnswer(answer(), other, NOW)).toEqual(unusable);
    expect(
      readEntryAnswer(
        answer({
          kind: 'PROVIDER_HOSTED_PAGE',
          handle: null,
          provider_account: null,
          client_key: null,
          url: 'https://pay.provider.example/c/1',
        }),
        PAYMENT,
        NOW,
      ),
    ).toEqual(unusable);
    for (const entry of [
      { client_key: null },
      { client_key: 'sk_test_never' },
      { client_key: 'rk_test_never' },
      { client_key: 'pk test' },
      { handle: null },
      { handle: '' },
      { provider_account: 7 },
      { valid_until: 'soon' },
      { valid_until: null },
    ]) {
      expect(readEntryAnswer(answer(entry), PAYMENT, NOW), JSON.stringify(entry)).toEqual(unusable);
    }
    for (const data of [null, undefined, 'x', [], {}, { payment_id: PAYMENT }, { entry: {} }]) {
      expect(readEntryAnswer(data, PAYMENT, NOW)).toEqual(unusable);
    }
  });

  it('review MINOR-6: a readable entry whose validity is not ahead of this clock is "expired" (ask again), never opened', () => {
    for (const until of ['2026-12-02T10:00:00.000Z', '2026-12-02T09:59:59.000Z']) {
      expect(readEntryAnswer(answer({ valid_until: until }), PAYMENT, NOW)).toEqual({
        kind: 'expired',
      });
    }
    // an unusable answer stays unusable whatever its validity
    expect(
      readEntryAnswer(
        answer({ client_key: 'sk_test_never', valid_until: '2026-12-02T09:00:00.000Z' }),
        PAYMENT,
        NOW,
      ),
    ).toEqual({ kind: 'unusable' });
  });
});

describe('FIX-HO-013 Part 2, P2-7: the origins of the card provider', () => {
  it('development and staging name the provider origins; production names none', () => {
    for (const env of ['development', 'staging'] as const) {
      expect(paymentEntryOrigins(env)).toEqual({
        connect: ['https://api.stripe.com'],
        frame: ['https://js.stripe.com', 'https://*.js.stripe.com', 'https://hooks.stripe.com'],
        script: ['https://js.stripe.com', 'https://*.js.stripe.com'],
      });
    }
    expect(paymentEntryOrigins('production')).toEqual({ connect: [], frame: [], script: [] });
  });

  it('the library is loaded from the provider origin the policy allows, over https', () => {
    const origin = new URL(PROVIDER_LIBRARY).origin;
    expect(paymentEntryOrigins('staging').script).toContain(origin);
    expect(PROVIDER_LIBRARY.startsWith('https://')).toBe(true);
  });
});

/** A stand-in for the provider's library and the page's document: records what it was given. */
function standIn(
  options: {
    readonly preloaded?: boolean;
    readonly loads?: boolean | 'empty';
    readonly submit?: () => unknown;
    readonly confirm?: () => unknown;
  } = {},
) {
  const seen = {
    scripts: [] as { src: string; removed: boolean }[],
    factory: [] as unknown[][],
    elements: [] as unknown[],
    created: [] as string[],
    mounted: [] as unknown[],
    confirmed: [] as Record<string, unknown>[],
    destroyed: 0,
  };
  const global: { Stripe?: unknown } = {};
  const factory = (...args: unknown[]) => {
    seen.factory.push(args);
    const elements = {
      create: (type: string) => {
        seen.created.push(type);
        return {
          mount: (container: unknown) => seen.mounted.push(container),
          destroy: () => {
            seen.destroyed += 1;
          },
        };
      },
      submit: () => Promise.resolve(options.submit?.() ?? {}),
    };
    return {
      elements: (config: unknown) => {
        seen.elements.push(config);
        return elements;
      },
      confirmSetup: (config: Record<string, unknown>) => {
        seen.confirmed.push(config);
        return Promise.resolve(
          options.confirm?.() ?? {
            setupIntent: { status: 'succeeded', payment_method: 'pm_1Abc' },
          },
        );
      },
    };
  };
  if (options.preloaded === true) global.Stripe = factory;
  const host: LibraryHost = {
    document: {
      createElement: () => {
        const listeners: Record<string, () => void> = {};
        const script = {
          src: '',
          async: false,
          removed: false,
          addEventListener: (name: string, run: () => void) => {
            listeners[name] = run;
          },
          remove: () => {
            script.removed = true;
          },
          fire: (name: string) => listeners[name]?.(),
        };
        return script;
      },
      head: {
        append: (script: { src: string; removed: boolean; fire: (name: string) => void }) => {
          seen.scripts.push(script);
          if (options.loads === false) script.fire('error');
          else if (options.loads === 'empty') script.fire('load');
          else {
            global.Stripe = factory;
            script.fire('load');
          }
        },
      },
    } as unknown as LibraryHost['document'],
    global,
    now: () => NOW,
  };
  return { host, seen };
}
const ENTRY: ProviderEntry = {
  handle: 'seti_1_secret_test',
  clientKey: 'pk_test_browser',
  account: 'acct_payee',
  validUntil: NOW + 60_000,
};
const CONTAINER = { id: 'fields' } as unknown as HTMLElement;
const RETURN = 'https://app.example/service/x/payment';

describe("FIX-HO-013 Part 2, P2-3: the provider's own fields", () => {
  it("loads the library once from the provider's origin and opens it with the key, the payee's account and the handle", async () => {
    const { host, seen } = standIn();
    const open = createFieldsOpener(host);
    const first = await open(ENTRY, CONTAINER);
    const second = await open(ENTRY, CONTAINER);
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(seen.scripts.map((s) => s.src)).toEqual(['https://js.stripe.com/v3/']);
    expect(seen.factory[0]).toEqual(['pk_test_browser', { stripeAccount: 'acct_payee' }]);
    expect(seen.elements[0]).toEqual({ clientSecret: 'seti_1_secret_test' });
    expect(seen.created).toEqual(['payment', 'payment']);
    expect(seen.mounted[0]).toBe(CONTAINER);
  });

  it('with no account the library is opened with the key alone; a library already on the page is not loaded again', async () => {
    const { host, seen } = standIn({ preloaded: true });
    await createFieldsOpener(host)({ ...ENTRY, account: null }, CONTAINER);
    expect(seen.scripts).toEqual([]);
    expect(seen.factory[0]).toEqual(['pk_test_browser']);
  });

  it('AC-5: a confirmed set-up hands back only the opaque method reference; the return address is the one given', async () => {
    const { host, seen } = standIn();
    const fields = await createFieldsOpener(host)(ENTRY, CONTAINER);
    expect(await fields?.confirm(RETURN)).toEqual({ kind: 'method', reference: 'pm_1Abc' });
    expect(Object.keys(seen.confirmed[0] ?? {}).sort()).toEqual([
      'confirmParams',
      'elements',
      'redirect',
    ]);
    expect(seen.confirmed[0]).toMatchObject({
      redirect: 'if_required',
      confirmParams: { return_url: RETURN },
    });
    const object = standIn({
      confirm: () => ({ setupIntent: { status: 'succeeded', payment_method: { id: 'pm_2' } } }),
    });
    const second = await createFieldsOpener(object.host)(ENTRY, CONTAINER);
    expect(await second?.confirm(RETURN)).toEqual({ kind: 'method', reference: 'pm_2' });
  });

  it('the provider\'s field validation is "incomplete": nothing is confirmed and no words of the provider are returned', async () => {
    const { host, seen } = standIn({
      submit: () => ({ error: { message: 'Your card number is incomplete.' } }),
    });
    const fields = await createFieldsOpener(host)(ENTRY, CONTAINER);
    const result = await fields?.confirm(RETURN);
    expect(result).toEqual({ kind: 'incomplete' });
    expect(seen.confirmed).toEqual([]);
  });

  it('a refused, unfinished, unreadable or card-shaped answer is "not taken": never a method', async () => {
    for (const confirm of [
      () => ({ error: { message: 'Your card was declined.' } }),
      () => ({ setupIntent: { status: 'requires_action', payment_method: 'pm_1' } }),
      () => ({ setupIntent: { status: 'processing', payment_method: 'pm_1' } }),
      () => ({}),
      () => {
        throw new Error('library failed');
      },
    ]) {
      const { host } = standIn({ confirm });
      const fields = await createFieldsOpener(host)(ENTRY, CONTAINER);
      expect(await fields?.confirm(RETURN)).toEqual({ kind: 'not_taken' });
    }
  });

  it('a set-up that succeeded with nothing this app can send is used up: a new entry is needed, and a card-shaped value is never a method', async () => {
    for (const method of [null, '4242424242424242', { id: 7 }]) {
      const { host } = standIn({
        confirm: () => ({ setupIntent: { status: 'succeeded', payment_method: method } }),
      });
      const fields = await createFieldsOpener(host)(ENTRY, CONTAINER);
      expect(await fields?.confirm(RETURN)).toEqual({ kind: 'expired' });
    }
  });

  it('P2-5: an entry past its validity asks the provider nothing; a closed entry destroys the fields once and confirms nothing', async () => {
    const expired = standIn();
    const late = await createFieldsOpener(expired.host)({ ...ENTRY, validUntil: NOW }, CONTAINER);
    expect(await late?.confirm(RETURN)).toEqual({ kind: 'expired' });
    expect(expired.seen.confirmed).toEqual([]);
    const { host, seen } = standIn();
    const fields = await createFieldsOpener(host)(ENTRY, CONTAINER);
    fields?.close();
    fields?.close();
    expect(seen.destroyed).toBe(1);
    expect(await fields?.confirm(RETURN)).toEqual({ kind: 'not_taken' });
    expect(seen.confirmed).toEqual([]);
  });

  it('a library that cannot be loaded opens nothing, removes its script and is tried again the next time', async () => {
    const { host, seen } = standIn({ loads: false });
    const open = createFieldsOpener(host);
    expect(await open(ENTRY, CONTAINER)).toBeUndefined();
    expect(await open(ENTRY, CONTAINER)).toBeUndefined();
    expect(seen.scripts.map((s) => s.removed)).toEqual([true, true]);
    expect(seen.factory).toEqual([]);
  });

  it('review MINOR-4: a script that loads without the library is a failed load too, and is not remembered', async () => {
    const { host, seen } = standIn({ loads: 'empty' });
    const open = createFieldsOpener(host);
    expect(await open(ENTRY, CONTAINER)).toBeUndefined();
    expect(await open(ENTRY, CONTAINER)).toBeUndefined();
    expect(seen.scripts.map((s) => s.removed)).toEqual([true, true]);
  });
});

describe('FIX-HO-013 Part 2 review MAJOR-1: the page is loaded as a document', () => {
  const payment = 'https://app.example/service/33333333-3333-4333-8333-333333333333/payment';
  it('a document loaded as the payment page (with or without a query) is; any other loaded page is not', () => {
    expect(loadedAsPaymentPage([{ name: payment }])).toBe(true);
    expect(loadedAsPaymentPage([{ name: `${payment}?redirect_status=succeeded` }])).toBe(true);
    for (const name of [
      'https://app.example/service/33333333-3333-4333-8333-333333333333',
      'https://app.example/service/33333333-3333-4333-8333-333333333333/scope',
      'https://app.example/home',
      'https://app.example/sign-in',
    ]) {
      expect(loadedAsPaymentPage([{ name }]), name).toBe(false);
    }
  });

  it('unknown is treated as loaded, so the page can never reload in a loop', () => {
    expect(loadedAsPaymentPage([])).toBe(true);
    expect(loadedAsPaymentPage([{ name: 'not an address' }])).toBe(true);
  });
});
