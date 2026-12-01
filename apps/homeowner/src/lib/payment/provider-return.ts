/**
 * The provider's return to this page (FIX-HO-013 D-7; Architecture Constitution section 15 rule 3).
 * A provider's hosted page sends the person back with words of its own in the address (for example
 * a "succeeded" status or a client secret). They are the browser's words, not Fixora's: this module
 * tells only THAT the person came back, so the page reads Fixora again, and removes the whole query
 * from the address at once. No value of the query is parsed, kept, shown, reported or sent.
 */

/** Whether the address carries anything after the path (a provider's return). */
export function isProviderReturn(search: string): boolean {
  return search.length > 1 && search.startsWith('?');
}

/** The address to keep: the path alone, so nothing of the return stays in history or a shared link. */
export function addressWithoutReturn(pathname: string): string {
  return pathname;
}
