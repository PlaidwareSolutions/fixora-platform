import { judgeAddress, parseAddress } from './addresses.js';

/**
 * The outbound destination guard (FIX-ECO-006 plan D-4 to D-6; outline G-13). It runs when staff
 * register an endpoint (`checkEndpoint`) and again at every send (the transport). There is no
 * exception, allow-list entry or test-only bypass: the Staging test receiver is reached through its
 * public HTTPS address like any partner.
 */

/** Why a destination was refused: a stable code, never the URL, the host or the address. */
export type DestinationRefusal =
  'SCHEME' | 'CREDENTIALS' | 'QUERY' | 'PORT' | 'HOST_NAME' | 'ADDRESS' | 'RESOLUTION';

/** One answer of a name lookup. */
export interface ResolvedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

/**
 * The lookup seam (D-6, D-15): every address the name resolves to. The deployable composes the
 * system resolver (`node:dns`); a test composes a scripted one. A rejection means the name did not
 * resolve.
 */
export type DestinationResolver = (hostname: string) => Promise<readonly ResolvedAddress[]>;

/**
 * A destination that passed the guard: the original host name (kept for the `Host` header and the
 * TLS server name), the one address the connection is pinned to, the port (always 443) and the path.
 */
export interface CheckedDestination {
  readonly hostname: string;
  readonly address: string;
  readonly family: 4 | 6;
  readonly port: 443;
  readonly path: string;
}

export type GuardResult =
  | { readonly ok: true; readonly destination: CheckedDestination }
  | { readonly ok: false; readonly refusal: DestinationRefusal };

/**
 * Host names refused before resolution (D-4): Fixora's private network (`*.railway.internal`, and
 * every `*.internal`), names that only mean something on a local network, and the special-use names
 * that never belong to a partner. Single-label names (`localhost`, `fixora-api`, `fixora-worker`,
 * `fixora-ai-worker`, `redis`, `postgres`) are refused by their shape.
 */
export const REFUSED_HOST_SUFFIXES: readonly string[] = Object.freeze([
  'localhost',
  'railway.internal',
  'internal',
  'local',
  'localdomain',
  'home.arpa',
  'invalid',
  'test',
  'example',
  'onion',
]);

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/** True when the host name may be resolved at all (D-4). */
export function isPermittedHostName(hostname: string): boolean {
  if (hostname.length === 0 || hostname.length > 253) return false;
  const labels = hostname.split('.');
  if (labels.length < 2) return false; // single-label
  if (!labels.every((label) => LABEL.test(label))) return false;
  // a name of digits and dots only is an address in disguise, never a partner's host name
  if (/^[0-9.]+$/.test(hostname)) return false;
  return !REFUSED_HOST_SUFFIXES.some(
    (suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`),
  );
}

const refused = (refusal: DestinationRefusal): GuardResult => Object.freeze({ ok: false, refusal });

interface ParsedUrl {
  readonly hostname: string;
  readonly path: string;
}

/** The URL rules that need no lookup: scheme, user information, query, fragment, port, host shape. */
function parseUrl(raw: string): ParsedUrl | DestinationRefusal {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return 'SCHEME';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'SCHEME';
  }
  if (url.protocol !== 'https:') return 'SCHEME';
  if (url.username !== '' || url.password !== '') return 'CREDENTIALS';
  if (url.search !== '' || url.hash !== '' || raw.includes('?') || raw.includes('#')) {
    return 'QUERY';
  }
  // WHATWG URL drops the default port, so an explicit ":443" reads as "" and any other port stays
  if (url.port !== '') return 'PORT';
  let hostname = url.hostname.toLowerCase();
  if (hostname.endsWith('.')) hostname = hostname.slice(0, -1);
  return { hostname, path: url.pathname };
}

function pinned(parsed: ParsedUrl, address: string, family: 4 | 6): GuardResult {
  return Object.freeze({
    ok: true,
    destination: Object.freeze({
      hostname: parsed.hostname,
      address,
      family,
      port: 443,
      path: parsed.path,
    }),
  });
}

/**
 * Checks a destination and pins it (D-4 to D-6). An address literal is judged directly; a name is
 * checked, resolved once, and **every** answer must pass: one refused answer refuses the destination,
 * so a mixed answer can never route to the refused one. The first answer is the pinned address.
 */
export async function checkDestination(
  raw: string,
  resolver: DestinationResolver,
): Promise<GuardResult> {
  const parsed = parseUrl(raw);
  if (typeof parsed === 'string') return refused(parsed);
  if (parseAddress(parsed.hostname) !== undefined) {
    const verdict = judgeAddress(parsed.hostname);
    return verdict.allowed ? pinned(parsed, verdict.address, verdict.family) : refused('ADDRESS');
  }
  if (!isPermittedHostName(parsed.hostname)) return refused('HOST_NAME');
  let answers: readonly ResolvedAddress[];
  try {
    answers = await resolver(parsed.hostname);
  } catch {
    return refused('RESOLUTION');
  }
  if (!Array.isArray(answers) || answers.length === 0) return refused('RESOLUTION');
  let first: { address: string; family: 4 | 6 } | undefined;
  for (const answer of answers as unknown[]) {
    const text =
      typeof answer === 'object' && answer !== null && 'address' in answer
        ? answer.address
        : undefined;
    if (typeof text !== 'string') return refused('RESOLUTION');
    const verdict = judgeAddress(text);
    if (!verdict.allowed) return refused('ADDRESS');
    first ??= { address: verdict.address, family: verdict.family };
  }
  if (first === undefined) return refused('RESOLUTION');
  return pinned(parsed, first.address, first.family);
}

/**
 * The registration check (D-4): the same guard, run when staff register an endpoint (FIX-ECO-002's
 * `RegisterWebhookEndpoint`). The transport runs it again at every send; a destination that passed
 * here may still be refused then.
 */
export async function checkEndpoint(
  raw: string,
  resolver: DestinationResolver,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly refusal: DestinationRefusal }> {
  const result = await checkDestination(raw, resolver);
  return result.ok ? Object.freeze({ ok: true }) : result;
}
