import type { HeaderGetter } from './headers.js';

/**
 * The three client headers of API & Contract Specification section 4, in the lower-case form
 * Node.js exposes header names in. They describe the calling application for the request log line
 * (section 29: `client_app/version`) and for nothing else: never for authentication, authorisation
 * or any business decision (FIX-API-001, decision D3).
 */
export const CLIENT_HEADERS = Object.freeze({
  client_app: 'x-fixora-client',
  client_version: 'x-fixora-client-version',
  client_build_id: 'x-fixora-build-id',
} as const);

export type ClientField = keyof typeof CLIENT_HEADERS;

/** Well-formed values only; an ill-formed header is dropped, never logged and never an error. */
export type ClientFields = Partial<Readonly<Record<ClientField, string>>>;

/** An application name such as `homeowner-web`: lower-case letters, digits and hyphens, 1 to 64 characters. */
const CLIENT_APP = /^[a-z][a-z0-9-]{0,63}$/;

/** A version or build identifier: letters, digits, `.`, `_`, `+` and `-`, 1 to 64 characters. */
const VERSION_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

const GRAMMAR: Readonly<Record<ClientField, RegExp>> = Object.freeze({
  client_app: CLIENT_APP,
  client_version: VERSION_TOKEN,
  client_build_id: VERSION_TOKEN,
});

/**
 * Reads the client headers under their grammar. The result carries only the well-formed ones, so a
 * log line can spread it without a second check; an ill-formed value cannot reach a log.
 */
export function readClientHeaders(get: HeaderGetter): ClientFields {
  const fields: Partial<Record<ClientField, string>> = {};
  for (const key of Object.keys(CLIENT_HEADERS) as ClientField[]) {
    const value = get(CLIENT_HEADERS[key]);
    if (typeof value === 'string' && GRAMMAR[key].test(value)) fields[key] = value;
  }
  return Object.freeze(fields);
}
