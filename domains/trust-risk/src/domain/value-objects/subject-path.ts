import { isRecord } from '@fixora/shared-types';

import { isUuid } from './identifiers.js';
import { GEOGRAPHY_LEVELS, type GeographyLevel, type GeographyNode } from './policy-scope.js';

/**
 * The subject path of an evaluation or a resolution read (ADR-0010 PE-3; FIX-RISK-002 decision
 * D8): `{ geography: { country?, state?, market?, serviceRegion? }, trade? }` with every ancestor
 * of the deepest geography level present, as the caller passes it to the `PolicySource` adapter,
 * `GetEffectivePolicy`, `previewPolicy` and `EvaluatePolicy`. Home Intelligence takes the path from
 * its own data; any other caller receives it as command input from the route. An incomplete or
 * malformed path is the caller's programming error: a `TypeError`, raised before any statement is
 * sent and never mapped to `POLICY_SOURCE_UNAVAILABLE`. Unlike a version scope (PE-2), a subject
 * may carry a trade: a subject has a trade even though no stored version is trade-scoped yet.
 *
 * The level formats are those of `PolicyScope` (ISO 3166-1 alpha-2 country, ISO 3166-2 state
 * inside it, Market and Service Region uuids, lower-cased as stored), so a well-formed subject
 * compares with stored scopes by plain equality. The trade is an identifier of at most 64
 * characters. No value is ever echoed in an error.
 */

/** A checked subject path: the geography nodes root first, and the trade or `null`. */
export interface SubjectPath {
  readonly geography: readonly GeographyNode[];
  readonly trade: string | null;
}

const COUNTRY = /^[A-Z]{2}$/;
const STATE = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;
const TRADE = /^[a-z0-9][a-z0-9_.-]{0,63}$/i;
const DIMENSIONS: readonly string[] = ['geography', 'trade'];

function present(value: unknown): boolean {
  return value !== undefined && value !== null;
}

function refuse(owner: string, rule: string): never {
  throw new TypeError(`${owner}: the subject path ${rule} (ADR-0010 PE-3)`);
}

function levelFormat(level: GeographyLevel, value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  switch (level) {
    case 'country':
      return COUNTRY.test(value) ? value : undefined;
    case 'state':
      return STATE.test(value) ? value : undefined;
    case 'market':
    case 'serviceRegion':
      return isUuid(value) ? value.toLowerCase() : undefined;
  }
}

/**
 * Checks a subject path and returns it frozen, or throws a `TypeError` naming the rule (never the
 * value) owned by `owner`: an object with only `geography` and `trade`; a geography of known levels
 * only; each present level in its format; every ancestor of the deepest present level present; a
 * state inside its country; a trade, when present, an identifier.
 */
export function assertSubjectPath(value: unknown, owner = 'assertSubjectPath'): SubjectPath {
  if (!isRecord(value) || Array.isArray(value)) refuse(owner, 'must be an object');
  if (Object.keys(value).some((key) => !DIMENSIONS.includes(key))) {
    refuse(owner, 'names a dimension other than geography and trade');
  }
  const geography: unknown = value.geography ?? {};
  if (!isRecord(geography) || Array.isArray(geography)) {
    refuse(owner, 'geography must be an object');
  }
  if (
    Object.keys(geography).some((key) => !(GEOGRAPHY_LEVELS as readonly string[]).includes(key))
  ) {
    refuse(owner, 'names a geography level that does not exist');
  }
  const nodes: GeographyNode[] = [];
  let missing = false;
  for (const level of GEOGRAPHY_LEVELS) {
    const raw: unknown = geography[level];
    if (!present(raw)) {
      missing = true;
      continue;
    }
    if (missing) refuse(owner, `has a ${level} without one of its ancestors`);
    const id = levelFormat(level, raw);
    if (id === undefined) refuse(owner, `has a malformed ${level}`);
    nodes.push(Object.freeze({ level, id }));
  }
  const [country, state] = nodes;
  if (state !== undefined && state.id.slice(0, 3) !== `${String(country?.id)}-`) {
    refuse(owner, 'has a state outside its country');
  }
  const trade: unknown = value.trade;
  if (present(trade) && (typeof trade !== 'string' || !TRADE.test(trade))) {
    refuse(owner, 'trade must be an identifier');
  }
  return Object.freeze({
    geography: Object.freeze(nodes),
    trade: typeof trade === 'string' ? trade : null,
  });
}
