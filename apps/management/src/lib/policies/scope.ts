/**
 * The scope of a new policy version (FIX-MGMT-004 D-5; ADR-0010 PE-2): exactly one geography node,
 * as the route accepts it: global, a country, a state of a country, a market or a service region.
 * Markets and regions are chosen from the server's own list (`listMarkets`), never typed. A trade
 * scope is not offered (PE-2). The patterns are the domain's; the server checks again.
 */

export type ScopeKind = 'global' | 'country' | 'state' | 'market' | 'service_region';

export interface ScopeText {
  readonly kind: ScopeKind;
  readonly country: string;
  readonly state: string;
  /** The chosen market or service region id. */
  readonly node: string;
}

export const EMPTY_SCOPE: ScopeText = Object.freeze({
  kind: 'global',
  country: '',
  state: '',
  node: '',
});

export const COUNTRY = /^[A-Z]{2}$/;
export const STATE = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;

export type ScopeNode =
  | Record<string, never>
  | { readonly country: string }
  | { readonly country: string; readonly state: string }
  | { readonly market: string }
  | { readonly service_region: string };

export type ScopeParsed =
  | { readonly ok: true; readonly node: ScopeNode }
  | { readonly ok: false; readonly problem: string };

export function scopeOf(scope: ScopeText): ScopeParsed {
  switch (scope.kind) {
    case 'global':
      return { ok: true, node: {} };
    case 'country':
      return COUNTRY.test(scope.country)
        ? { ok: true, node: { country: scope.country } }
        : { ok: false, problem: 'The country is two capital letters, for example US.' };
    case 'state':
      if (!COUNTRY.test(scope.country)) {
        return { ok: false, problem: 'The country is two capital letters, for example US.' };
      }
      if (!STATE.test(scope.state)) {
        return { ok: false, problem: 'The state is an ISO 3166-2 code such as US-TX.' };
      }
      if (!scope.state.startsWith(`${scope.country}-`)) {
        return { ok: false, problem: 'The state must belong to the country.' };
      }
      return { ok: true, node: { country: scope.country, state: scope.state } };
    case 'market':
      return scope.node === ''
        ? { ok: false, problem: 'Choose a market.' }
        : { ok: true, node: { market: scope.node } };
    case 'service_region':
      return scope.node === ''
        ? { ok: false, problem: 'Choose a service region.' }
        : { ok: true, node: { service_region: scope.node } };
  }
}

/** A stored scope path as text (`PolicyScopeResponse.geography`), with names where known. */
export function scopeText(
  geography: {
    readonly country?: string;
    readonly state?: string;
    readonly market?: string;
    readonly service_region?: string;
  },
  names: ReadonlyMap<string, string> = new Map(),
): string {
  const parts: string[] = [];
  if (geography.country !== undefined) parts.push(`country ${geography.country}`);
  if (geography.state !== undefined) parts.push(`state ${geography.state}`);
  if (geography.market !== undefined) {
    parts.push(`market ${names.get(geography.market) ?? geography.market}`);
  }
  if (geography.service_region !== undefined) {
    parts.push(`region ${names.get(geography.service_region) ?? geography.service_region}`);
  }
  return parts.length === 0 ? 'Global (everywhere)' : parts.join(', ');
}
