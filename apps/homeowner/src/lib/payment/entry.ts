import type { ClientSettings } from '../settings';

/**
 * The provider's card entry, as a client port (FIX-HO-013 D-6 and Part 2, P2-2 to P2-7; FIX-COM-006
 * plan D-3; outline G-13). The card is entered only on the provider's own fields; this app receives
 * back ONE thing, the provider's opaque payment-method reference, which it keeps in memory for the
 * one send of the authorization and never stores, logs or reports. No Fixora code reads, holds or
 * logs a card number or security code: this lane has no card field at all (`source-scan.test.ts`).
 *
 * Kinds:
 * - `provider` (hand-off H-2; OD-W6-17, owner 2026-12-01: Stripe Connect, direct charges): the
 *   server's `preparePaymentEntry` answer opens Stripe's own fields, in Stripe's frames, with the
 *   public browser key, the payee's account and the short-lived handle of that answer.
 * - `fixture` (development only, and only when the server says no provider is configured): no card
 *   field; "Use the test payment method" hands back an opaque test reference, standing in for the
 *   provider's fields against the scripted provider of the test suites.
 * - `unavailable`: card entry is not offered; the page names the contact. Production always
 *   (OD-W6-09: test mode only until Wave 11), and staging while no provider is configured.
 *
 * This is the one web-client module that names the vendor (`ARCH_VENDOR_SDK_SINGLE_MODULE`). The
 * vendor's browser library is never bundled: it is loaded from the vendor's own origin when a
 * `provider` entry opens, and the page's content security policy allows that origin on the payment
 * page only (`paymentEntryOrigins`, ADR-0021).
 */
export type PaymentEntryKind = 'fixture' | 'provider' | 'unavailable';

/** Whether the page may open card entry at all: it asks the server, or offers nothing (P2-2). */
export type EntryOffer = 'ask' | 'unavailable';

export function entryOfferFor(appEnv: ClientSettings['appEnv']): EntryOffer {
  return appEnv === 'production' ? 'unavailable' : 'ask';
}

/** What the page falls back to when the server says no provider is configured (P2-2). */
export function fallbackKindFor(appEnv: ClientSettings['appEnv']): 'fixture' | 'unavailable' {
  return appEnv === 'development' ? 'fixture' : 'unavailable';
}

/**
 * The server takes no payment (`payment_available`): said before anything is pressed. It begins as the
 * refusal does (`COMMAND_WORDS.notAvailable`), but not "nothing was charged": an earlier payment of the
 * same request can stand beside it.
 */
export const PAYMENT_OFF_TEXT =
  'Payment cannot be taken in this app now. You do not need to enter a card.';

/** What the entry hands back. Only `method` carries anything, and that is an opaque reference. */
export type EntryResult =
  { readonly kind: 'method'; readonly reference: string } | { readonly kind: 'cancelled' };

/** The contract's shape of a payment-method reference (`AuthorizePaymentRequest`). */
const REFERENCE = /^[\x21-\x7e]{1,255}$/;

/** Whether a value is a reference the authorization may carry (an opaque token, never digits alone). */
export function isMethodReference(value: string): boolean {
  return REFERENCE.test(value) && !/^[0-9 -]+$/.test(value);
}

/** The development fixture's reference: opaque, random, never shaped like a card number. */
export function fixtureReference(newId: () => string = () => crypto.randomUUID()): string {
  return `fixture-method-${newId()}`;
}

/**
 * The origins the provider's fields need, for the payment page's content security policy only
 * (P2-7; ADR-0021 note of 2026-12-02). None in production, where no entry is offered.
 */
export interface EntryOrigins {
  readonly connect: readonly string[];
  readonly frame: readonly string[];
  readonly script: readonly string[];
}

const NO_ORIGINS: EntryOrigins = Object.freeze({
  connect: Object.freeze([]),
  frame: Object.freeze([]),
  script: Object.freeze([]),
});

const PROVIDER_ORIGINS: EntryOrigins = Object.freeze({
  connect: Object.freeze(['https://api.stripe.com']),
  frame: Object.freeze([
    'https://js.stripe.com',
    'https://*.js.stripe.com',
    'https://hooks.stripe.com',
  ]),
  script: Object.freeze(['https://js.stripe.com', 'https://*.js.stripe.com']),
});

export function paymentEntryOrigins(appEnv: ClientSettings['appEnv']): EntryOrigins {
  return entryOfferFor(appEnv) === 'ask' ? PROVIDER_ORIGINS : NO_ORIGINS;
}

/** What a `provider` entry is opened with: the readable part of the server's answer, in memory only. */
export interface ProviderEntry {
  /** The provider's short-lived handle of this one entry. Never stored, logged or reported. */
  readonly handle: string;
  /** The provider's public browser key (never a secret key). */
  readonly clientKey: string;
  /** The provider account the entry belongs to (direct charges: the payee's), or null. */
  readonly account: string | null;
  /** When the entry stops being valid (milliseconds since the epoch). */
  readonly validUntil: number;
}

export type EntryAnswer =
  | { readonly kind: 'provider'; readonly entry: ProviderEntry }
  /** An answer this app does not open: a hosted page (P2-4), no key, or an unreadable one. */
  | { readonly kind: 'unusable' }
  /** A readable entry whose validity is not ahead of this device's clock: ask for a new one. */
  | { readonly kind: 'expired' };

const UNUSABLE: EntryAnswer = Object.freeze({ kind: 'unusable' });
const PRINTABLE = /^[\x21-\x7e]{1,512}$/;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const printable = (value: unknown): value is string =>
  typeof value === 'string' && PRINTABLE.test(value);

/**
 * Reads `PaymentEntryResponse` for the payment asked about. Only provider-hosted fields with a
 * public browser key and a validity still ahead are opened; a secret-shaped key is never opened.
 */
export function readEntryAnswer(data: unknown, paymentId: string, now: number): EntryAnswer {
  if (!isRecord(data) || !isRecord(data.entry)) return UNUSABLE;
  if (typeof data.payment_id !== 'string') return UNUSABLE;
  if (data.payment_id.toLowerCase() !== paymentId.toLowerCase()) return UNUSABLE;
  const { kind, handle, provider_account: account, client_key: clientKey } = data.entry;
  const until = data.entry.valid_until;
  if (kind !== 'PROVIDER_HOSTED_FIELDS') return UNUSABLE;
  if (!printable(handle) || !printable(clientKey)) return UNUSABLE;
  // the browser key is the public one: a key of any other class is never handed to a page script
  if (!clientKey.startsWith('pk_')) return UNUSABLE;
  if (account !== null && !printable(account)) return UNUSABLE;
  const validUntil = typeof until === 'string' ? Date.parse(until) : Number.NaN;
  if (!Number.isFinite(validUntil)) return UNUSABLE;
  // the server's clock against this device's: not a verdict on the provider, only "ask again"
  if (validUntil <= now) return Object.freeze({ kind: 'expired' });
  return Object.freeze({
    kind: 'provider',
    entry: Object.freeze({ handle, clientKey, account, validUntil }),
  });
}

/** What asking the provider's fields to take the card answers. */
export type ConfirmResult =
  | { readonly kind: 'method'; readonly reference: string }
  /** The provider's fields want something more from the person, shown inside its own frame. */
  | { readonly kind: 'incomplete' }
  /** The provider did not take the card: nothing reached Fixora; the person may try again. */
  | { readonly kind: 'not_taken' }
  /** This entry can take nothing more (its validity passed, or it is used up): a new one is needed. */
  | { readonly kind: 'expired' };

/** The provider's mounted fields. Nothing of the card is readable through this handle. */
export interface MountedFields {
  /** Asks the provider to take what the person entered. `returnAddress`: this page, path only. */
  confirm(returnAddress: string): Promise<ConfirmResult>;
  /** Removes the provider's fields from the page. */
  close(): void;
}

/** Opens the provider's fields inside `container`; undefined when its library cannot be used. */
export type FieldsOpener = (
  entry: ProviderEntry,
  container: HTMLElement,
) => Promise<MountedFields | undefined>;

/** The address the provider's browser library is loaded from: the provider's own origin, always. */
export const PROVIDER_LIBRARY = 'https://js.stripe.com/v3/';

/** The library surface this module uses, and nothing else (typed structurally; never bundled). */
interface VendorElement {
  mount(container: HTMLElement): void;
  destroy(): void;
}
interface VendorElements {
  create(type: 'payment'): VendorElement;
  submit(): Promise<{ readonly error?: unknown }>;
}
interface VendorClient {
  elements(options: { readonly clientSecret: string }): VendorElements;
  confirmSetup(options: {
    readonly elements: VendorElements;
    readonly redirect: 'if_required';
    readonly confirmParams: { readonly return_url: string };
  }): Promise<{
    readonly error?: unknown;
    readonly setupIntent?: {
      readonly status?: unknown;
      readonly payment_method?: unknown;
    };
  }>;
}
type VendorFactory = (key: string, options?: { readonly stripeAccount: string }) => VendorClient;

/** Where the library is loaded: the page's own document and window, or a test's stand-ins. */
export interface LibraryHost {
  readonly document: Pick<Document, 'createElement' | 'head'>;
  readonly global: object;
  readonly now: () => number;
}

const pending = new WeakMap<object, Promise<VendorFactory | undefined>>();

/** Loads the provider's library once, by a script element from the provider's own origin. */
function loadLibrary(host: LibraryHost): Promise<VendorFactory | undefined> {
  const present = (): VendorFactory | undefined =>
    'Stripe' in host.global && typeof host.global.Stripe === 'function'
      ? (host.global.Stripe as VendorFactory)
      : undefined;
  const known = present();
  if (known !== undefined) return Promise.resolve(known);
  const waiting = pending.get(host.global);
  if (waiting !== undefined) return waiting;
  let settle: (factory: VendorFactory | undefined) => void = () => undefined;
  const loading = new Promise<VendorFactory | undefined>((resolve) => {
    settle = resolve;
  });
  pending.set(host.global, loading);
  const script = host.document.createElement('script');
  script.src = PROVIDER_LIBRARY;
  script.async = true;
  const failed = (): void => {
    // a failed load is not remembered: the next opening tries again
    pending.delete(host.global);
    script.remove();
    settle(undefined);
  };
  script.addEventListener('load', () => {
    const factory = present();
    // a script that loaded without the library (a blocked or rewritten answer) is a failed load
    if (factory === undefined) failed();
    else settle(factory);
  });
  script.addEventListener('error', failed);
  host.document.head.append(script);
  return loading;
}

function methodOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (isRecord(value) && typeof value.id === 'string') return value.id;
  return undefined;
}

/**
 * Opens the provider's fields with the server's entry (P2-3). The provider draws and reads the card
 * inside its own frames; this function sees only whether the set-up succeeded and, then, the
 * provider's opaque payment-method reference. The provider's error text is never read or returned.
 */
export function createFieldsOpener(host: LibraryHost): FieldsOpener {
  return async (entry, container) => {
    try {
      const factory = await loadLibrary(host);
      if (factory === undefined) return undefined;
      const client =
        entry.account === null
          ? factory(entry.clientKey)
          : factory(entry.clientKey, { stripeAccount: entry.account });
      const elements = client.elements({ clientSecret: entry.handle });
      const element = elements.create('payment');
      element.mount(container);
      let closed = false;
      return Object.freeze({
        async confirm(returnAddress: string): Promise<ConfirmResult> {
          if (closed) return { kind: 'not_taken' };
          if (host.now() >= entry.validUntil) return { kind: 'expired' };
          try {
            const submitted = await elements.submit();
            if (submitted.error !== undefined && submitted.error !== null) {
              return { kind: 'incomplete' };
            }
            const answer = await client.confirmSetup({
              elements,
              redirect: 'if_required',
              confirmParams: { return_url: returnAddress },
            });
            if (answer.error !== undefined && answer.error !== null) return { kind: 'not_taken' };
            if (answer.setupIntent?.status !== 'succeeded') return { kind: 'not_taken' };
            const reference = methodOf(answer.setupIntent.payment_method);
            if (reference === undefined || !isMethodReference(reference)) {
              // the set-up is used up and gave nothing this app can send: only a new entry helps
              return { kind: 'expired' };
            }
            return { kind: 'method', reference };
          } catch {
            return { kind: 'not_taken' };
          }
        },
        close(): void {
          if (closed) return;
          closed = true;
          try {
            element.destroy();
          } catch {
            // the provider's fields are already gone
          }
        },
      });
    } catch {
      return undefined;
    }
  };
}

/** The page's opener: the browser's own document and window. */
export const openProviderFields: FieldsOpener = (entry, container) =>
  createFieldsOpener({ document, global: window, now: () => Date.now() })(entry, container);
