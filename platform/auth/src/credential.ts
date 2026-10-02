import { inspect } from 'node:util';

/**
 * Implementation safety bound on the length of an inbound `Authorization` header value, protecting
 * the parser from unbounded input. Not a policy: a longer value is reported as malformed, never
 * read further.
 */
export const MAX_AUTHORIZATION_HEADER_LENGTH = 8192;

const REDACTED = '[REDACTED]';

/**
 * `Bearer` credentials per RFC 6750 section 2.1 over the RFC 7235 `credentials` grammar: the scheme
 * compared case-insensitively, one or more blanks, then one `token68`
 * (`1*( ALPHA / DIGIT / "-" / "." / "_" / "~" / "+" / "/" ) *"="`). Nothing else, no parameters.
 */
const BEARER = /^Bearer[ \t]+([A-Za-z0-9\-._~+/]+=*)$/i;

/**
 * A presented bearer token. The value is reached only through an explicit `reveal()`, and every
 * implicit conversion (`String()`, template literals, `JSON.stringify`, `util.inspect` and so
 * `console.log`) yields `[REDACTED]`, so a parsed credential cannot leak through a log line, an
 * error detail or a serialised structure by accident. This is defence in depth, not permission:
 * code that holds a revealed token is responsible for never writing it anywhere (Architecture
 * Constitution section 20.7; Data Architecture section 9, credentials are RESTRICTED).
 */
export class BearerCredential {
  readonly scheme = 'bearer';
  readonly #token: string;

  constructor(token: string) {
    this.#token = token;
  }

  /** The token, for the provider adapter that verifies it and for nothing else. */
  reveal(): string {
    return this.#token;
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): { readonly scheme: 'bearer'; readonly token: string } {
    return { scheme: this.scheme, token: REDACTED };
  }

  [inspect.custom](): string {
    return `BearerCredential ${REDACTED}`;
  }
}

/**
 * What a provider is asked to verify. Closed to the one transport this requirement supports; a
 * later requirement that adds a cookie or session mechanism widens this union deliberately.
 */
export type AuthCredential = BearerCredential;

/**
 * The three semantically distinct outcomes of reading an `Authorization` header (FIX-PLAT-004
 * approved transport boundary): nothing was presented; a supported credential was presented; or
 * authentication material was presented that is malformed or uses a scheme this requirement does
 * not support. The third is never folded into the first: presented material that cannot be
 * verified is an authentication failure, not a clean anonymous request.
 */
export type ParsedAuthorization =
  | { readonly kind: 'absent' }
  | { readonly kind: 'credential'; readonly credential: AuthCredential }
  | { readonly kind: 'malformed' };

const ABSENT: ParsedAuthorization = Object.freeze({ kind: 'absent' });
const MALFORMED: ParsedAuthorization = Object.freeze({ kind: 'malformed' });

/**
 * Reads the raw `Authorization` header value as the HTTP framework presents it, without knowing
 * the framework: `undefined` or `null` means the header was not sent. Never throws. `absent` for
 * no header, an empty value or blanks only; `credential` for a well-formed `Bearer` token;
 * `malformed` for everything else, including another scheme (unsupported here), a missing or
 * illegal token, a non-string value such as a repeated header, and a value over the safety bound.
 * The token is never part of the result except inside the redacting `BearerCredential`.
 */
export function parseAuthorizationHeader(value: unknown): ParsedAuthorization {
  if (value === undefined || value === null) return ABSENT;
  if (typeof value !== 'string') return MALFORMED;
  if (value.length > MAX_AUTHORIZATION_HEADER_LENGTH) return MALFORMED;
  const trimmed = value.trim();
  if (trimmed === '') return ABSENT;
  const match = BEARER.exec(trimmed);
  const token = match?.[1];
  if (token === undefined) return MALFORMED;
  return Object.freeze({ kind: 'credential', credential: new BearerCredential(token) });
}
