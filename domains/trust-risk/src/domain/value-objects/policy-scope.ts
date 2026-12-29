import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import { POLICY_SCOPE_INVALID } from '../errors/risk-errors.js';
import { isUuid } from './identifiers.js';

/**
 * The scope of a policy version (ADR-0010 PE-1 and PE-2; FIX-RISK-001 decision D3): at most one
 * node per dimension, its deepest level, with the full geography path to that node, fixed at
 * creation. The geography dimension is Country (ISO 3166-1 alpha-2), State (ISO 3166-2, inside its
 * country), Market and Service Region (Home Intelligence identifiers); the path is the set of
 * ancestor levels, so every ancestor of the deepest present level is present. The trade dimension
 * is one Marketplace & Supply id or absent (any trade); which policies may carry one is the declaration's
 * `tradeScopes` (PE-2 as amended 2026-12-28). No level present is the Global scope.
 *
 * "Malformed" is the code format only (step 5, AC-07). Whether a well-formed code is in the ISO
 * 3166 lists is checked by no Wave 1 requirement (hand-off H-1), and whether a Market or Service
 * Region exists is confirmed by the FIX-RISK-005 route through Home Intelligence (PE-15), never
 * here. No scope value is a code constant.
 */

/** The geography levels, root first. */
export const GEOGRAPHY_LEVELS = Object.freeze([
  'country',
  'state',
  'market',
  'serviceRegion',
] as const);

export type GeographyLevel = (typeof GEOGRAPHY_LEVELS)[number];

/** Why a scope is refused; the closed set of `POLICY_SCOPE_INVALID` `details.reason`. */
export const POLICY_SCOPE_INVALID_REASONS = Object.freeze([
  /** A level is present without one of its ancestors. */
  'missing-ancestor',
  /** The country is not two upper-case letters. */
  'malformed-country',
  /** The state is not an ISO 3166-2 code (`XX-` and one to three upper-case letters or digits). */
  'malformed-state',
  /** The state's country prefix is not the scope's country. */
  'state-outside-country',
  /** A Market or Service Region identifier is not a uuid. */
  'malformed-identifier',
  /** A trade node on a policy that is not declared with trade scopes (PE-2 as amended 2026-12-28). */
  'trade-not-supported',
  /** The input is not a scope object, or names a level or dimension that does not exist. */
  'unknown-level',
] as const);

export type PolicyScopeInvalidReason = (typeof POLICY_SCOPE_INVALID_REASONS)[number];

/** The geography of a scope: only the present levels, as keys of a frozen object. */
export interface ScopeGeography {
  readonly country?: string;
  readonly state?: string;
  readonly market?: string;
  readonly serviceRegion?: string;
}

/**
 * A validated scope. Its shape is the input shape, so `PolicyScope.create` of a scope returns an
 * equal scope. `trade` is present only on a trade-scoped version: its Marketplace & Supply id.
 */
export interface PolicyScope {
  readonly geography: ScopeGeography;
  readonly trade?: string;
}

/** What `PolicyScope.create` reads: absent, `undefined` and `null` all mean "level not present". */
export interface PolicyScopeInput {
  readonly geography?: {
    readonly country?: string | null | undefined;
    readonly state?: string | null | undefined;
    readonly market?: string | null | undefined;
    readonly serviceRegion?: string | null | undefined;
  } | null;
  readonly trade?: unknown;
}

/** One node of the stored geography path. */
export interface GeographyNode {
  readonly level: GeographyLevel;
  readonly id: string;
}

const COUNTRY = /^[A-Z]{2}$/;
const STATE = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;
const DIMENSIONS: readonly string[] = ['geography', 'trade'];

function invalid(reason: PolicyScopeInvalidReason): AppError {
  return new AppError(POLICY_SCOPE_INVALID, { details: { reason } });
}

function present(value: unknown): boolean {
  return value !== undefined && value !== null;
}

/**
 * Validates a scope input and returns a frozen `PolicyScope`, or throws `POLICY_SCOPE_INVALID` with
 * `details.reason` and no input value. The checks run in a fixed order, so an input with several
 * faults always reports the first: the shape (`unknown-level`), the format of each present level
 * (country, state, then the two identifiers and the trade's), the ancestor chain, and last the
 * state's country prefix. Market and Service Region ids are stored lower-cased.
 */
function create(input: unknown): PolicyScope {
  if (!isRecord(input) || Object.keys(input).some((key) => !DIMENSIONS.includes(key))) {
    throw invalid('unknown-level');
  }
  const geographyInput: unknown = input.geography;
  if (
    present(geographyInput) &&
    (!isRecord(geographyInput) ||
      Object.keys(geographyInput).some(
        (key) => !(GEOGRAPHY_LEVELS as readonly string[]).includes(key),
      ))
  ) {
    throw invalid('unknown-level');
  }

  const levels = isRecord(geographyInput) ? geographyInput : {};
  const { country, state, market, serviceRegion } = levels;
  const { trade } = input;
  if (present(country) && (typeof country !== 'string' || !COUNTRY.test(country))) {
    throw invalid('malformed-country');
  }
  if (present(state) && (typeof state !== 'string' || !STATE.test(state))) {
    throw invalid('malformed-state');
  }
  for (const identifier of [market, serviceRegion, trade]) {
    if (present(identifier) && !isUuid(identifier)) throw invalid('malformed-identifier');
  }
  if (
    (present(state) && !present(country)) ||
    (present(market) && !present(state)) ||
    (present(serviceRegion) && !present(market))
  ) {
    throw invalid('missing-ancestor');
  }
  if (typeof state === 'string' && state.slice(0, 3) !== `${String(country)}-`) {
    throw invalid('state-outside-country');
  }

  const geography: { -readonly [K in keyof ScopeGeography]: string } = {};
  if (typeof country === 'string') geography.country = country;
  if (typeof state === 'string') geography.state = state;
  if (typeof market === 'string') geography.market = market.toLowerCase();
  if (typeof serviceRegion === 'string') geography.serviceRegion = serviceRegion.toLowerCase();
  return Object.freeze({
    geography: Object.freeze(geography),
    ...(typeof trade === 'string' ? { trade: trade.toLowerCase() } : {}),
  });
}

/** The stored geography path, root first: every present level, ending at the deepest node. */
function geographyPath(scope: PolicyScope): readonly GeographyNode[] {
  const path: GeographyNode[] = [];
  for (const level of GEOGRAPHY_LEVELS) {
    const id = scope.geography[level];
    if (id !== undefined) path.push(Object.freeze({ level, id }));
  }
  return Object.freeze(path);
}

/** The deepest geography node, or `undefined` for the Global scope. */
function deepestNode(scope: PolicyScope): GeographyNode | undefined {
  return geographyPath(scope).at(-1);
}

/** True when two scopes are the same exact scope (PE-7(a) compares exact scopes). */
function sameScope(left: PolicyScope, right: PolicyScope): boolean {
  return (
    left.trade === right.trade &&
    GEOGRAPHY_LEVELS.every((level) => left.geography[level] === right.geography[level])
  );
}

/** The Global scope: no level present. */
const GLOBAL: PolicyScope = Object.freeze({ geography: Object.freeze({}) });

/** The scope value object's operations; `PolicyScope` is also its type. */
export const PolicyScope = Object.freeze({ create, geographyPath, deepestNode, sameScope, GLOBAL });
