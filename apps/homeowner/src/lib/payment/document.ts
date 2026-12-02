import { isPaymentPath } from '../routes';

/**
 * Whether this document was LOADED as the payment page (FIX-HO-013 Part 2 review, MAJOR-1). The
 * content security policy that allows the card provider's frames is a header of the loaded
 * document (`proxy.ts`), so a payment page reached by a client-side route change still carries the
 * policy of the page the document was loaded as, and the provider's fields would be blocked. The
 * screen asks this once when it mounts and, when the answer is no, loads the page as a document.
 * Unknown (no navigation timing in this browser) counts as loaded: the page never reloads in a loop.
 */
export function loadedAsPaymentPage(entries: readonly { readonly name: string }[]): boolean {
  const loaded = entries[0]?.name;
  if (loaded === undefined) return true;
  try {
    return isPaymentPath(new URL(loaded).pathname);
  } catch {
    return true;
  }
}
