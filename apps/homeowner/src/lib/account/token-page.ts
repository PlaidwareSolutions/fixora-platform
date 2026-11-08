/**
 * The token page helpers (FIX-HO-021): the reset message links to a page whose address carries a
 * one-time token. The token is read once, the address is replaced at once (so it is in neither the
 * address bar nor the history entry the person can return to), and the caller keeps it in memory only.
 * Nothing here logs, stores or reports it.
 */

export interface LocationLike {
  readonly pathname: string;
  readonly search: string;
}
export interface HistoryLike {
  replaceState(data: unknown, unused: string, url?: string | URL | null): void;
}

/** A provider token is a short run of URL-safe characters; anything else is not one. */
const TOKEN = /^[A-Za-z0-9._~-]{8,512}$/;

/**
 * Takes the token out of the address: returns it (or `undefined` when the address carried none or
 * something that is not a token) and replaces the address with the bare path in every case, so a
 * malformed or unexpected query string is not left in the address bar either.
 */
export function takeResetToken(location: LocationLike, history: HistoryLike): string | undefined {
  const token = new URLSearchParams(location.search).get('token');
  history.replaceState(null, '', location.pathname);
  return token !== null && TOKEN.test(token) ? token : undefined;
}
