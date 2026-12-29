import type { PolicyVersionDetailResponse } from '@fixora/api-client';
import {
  CURRENCIES,
  currencyExponent,
  isMoneyError,
  isPositive,
  isSupportedCurrency,
  money,
  parseDecimal,
  toDecimalString,
} from '@fixora/money';

import { periodOf } from '../policies/lifecycle';
import type { ScopeNode } from '../policies/scope';
import type { VersionSummary } from '../policies/use-policies';

/**
 * The lowest job prices as one list (FIX-MGMT-008): a row for each trade and place, read from the
 * versions of the policy that holds them. The server decides which one binds a job; this only
 * arranges what it answered. The one module of this app that reads or writes an amount: typed text
 * goes through `@fixora/money` (ADR-0018 M-17, never rounded).
 */

/** The policy that holds the list, one version for each trade and place (C-10). */
export const PRICE_POLICY = 'service.minimum-job-price';

/** Every amount entered here is an example: the owner has approved none (OD-W6-05, OD-W9-19). */
export const PLACEHOLDER_MARK = '(Placeholder)';

// amounts ------------------------------------------------------------------------------------------

export type AmountParsed =
  | { readonly ok: true; readonly minor: number; readonly currency: string; readonly text: string }
  | { readonly ok: false; readonly problem: string };

/** The one currency of the table (ADR-0018 M-2), as the technician's price entry chooses it. */
const listCurrency = (): string | undefined =>
  CURRENCIES.length === 1 ? CURRENCIES[0]?.code : undefined;

/** "$1,250.00", from whole cents; any other currency by its code. */
export function amountText(minor: number, currency: string): string {
  const [whole = '', cents] = toDecimalString(money(BigInt(minor), currency)).split('.');
  const thousands = whole.replace(/\B(?=(\d{3})+$)/g, ',');
  const grouped = cents === undefined ? thousands : `${thousands}.${cents}`;
  return currency === 'USD' ? `$${grouped}` : `${grouped} ${currency}`;
}

/** A price as typed: dollars, a leading "$" and commas between thousands allowed. */
export function parseAmount(typed: string): AmountParsed {
  const currency = listCurrency();
  if (currency === undefined) {
    return { ok: false, problem: 'No price can be entered just now.' };
  }
  const text = typed.trim().replace(/^\$\s*/, '');
  const plain = /^\d{1,3}(,\d{3})+(\.\d*)?$/.test(text) ? text.replaceAll(',', '') : text;
  try {
    const amount = parseDecimal(plain, currency);
    if (!isPositive(amount)) return { ok: false, problem: 'Enter more than $0.' };
    const minor = Number(amount.amountMinor);
    if (!Number.isSafeInteger(minor)) return { ok: false, problem: 'That amount is too large.' };
    return { ok: true, minor, currency, text: amountText(minor, currency) };
  } catch (error) {
    if (!isMoneyError(error)) throw error;
    return {
      ok: false,
      problem:
        error.code === 'MONEY_TOO_PRECISE'
          ? `Use at most ${String(currencyExponent(currency))} digits after the point.`
          : error.code === 'MONEY_OUT_OF_RANGE'
            ? 'That amount is too large.'
            : 'Enter dollars and cents, for example 95 or 95.50.',
    };
  }
}

/** The values of a new version. Always marked: this list holds examples only. */
export const priceValues = (amount: Extract<AmountParsed, { ok: true }>) =>
  Object.freeze({
    minimumAmountMinor: amount.minor,
    currency: amount.currency,
    placeholder: true,
  });

/** What a stored version says, in words; a value that is no amount is said, never guessed. */
export interface PriceView {
  readonly text: string;
  /** The dollars as the form takes them; absent when there is no amount. */
  readonly typed?: string;
  readonly placeholder: boolean;
}

export function priceView(values: Readonly<Record<string, unknown>>): PriceView {
  const { minimumAmountMinor: minor, currency, placeholder } = values;
  const marked = placeholder !== false;
  if (typeof minor === 'object' && minor !== null) {
    return { text: 'Not decided yet', placeholder: marked };
  }
  if (
    typeof minor !== 'number' ||
    !Number.isSafeInteger(minor) ||
    minor <= 0 ||
    typeof currency !== 'string' ||
    !isSupportedCurrency(currency)
  ) {
    return { text: 'Not a usable amount', placeholder: marked };
  }
  return {
    text: amountText(minor, currency),
    typed: toDecimalString(money(BigInt(minor), currency)),
    placeholder: marked,
  };
}

// rows ---------------------------------------------------------------------------------------------

export interface PricedVersion extends VersionSummary {
  /** Absent for a version that applies no more: read when its row is opened. */
  readonly values?: PolicyVersionDetailResponse['values'] | undefined;
}

export interface TradeName {
  readonly id: string;
  readonly label: string;
  readonly active: boolean;
}

/** The one trade and place of a version, as the create route takes it. */
export function nodeOf(scope: VersionSummary['scope']): ScopeNode {
  const { country, state, market, service_region: region } = scope.geography;
  const place: ScopeNode =
    region !== undefined
      ? { service_region: region }
      : market !== undefined
        ? { market }
        : state !== undefined
          ? { ...(country === undefined ? {} : { country }), state }
          : country !== undefined
            ? { country }
            : {};
  return scope.trade === undefined ? place : { ...place, trade: scope.trade };
}

/** The same trade and place gives the same key, whether stored or about to be created. */
export const rowKey = (node: ScopeNode): string =>
  [
    node.trade ?? 'every-trade',
    node.service_region ?? node.market ?? node.state ?? node.country ?? 'everywhere',
  ].join(':');

export function placeText(node: ScopeNode, names: ReadonlyMap<string, string>): string {
  const id = node.service_region ?? node.market;
  if (id !== undefined) return names.get(id) ?? 'A place whose name could not be read';
  return node.state ?? node.country ?? 'Everywhere';
}

/** The price of a wider row that counts where a row has none of its own. */
export interface WiderPrice {
  readonly version: PricedVersion;
  /** The row it comes from, in words: the trade alone when the place is the same. */
  readonly from: string;
}

const LEVELS = ['country', 'state', 'market', 'service_region'] as const;
const depth = ({ geography }: VersionSummary['scope']): number =>
  LEVELS.filter((level) => geography[level] !== undefined).length;

/** Whether every job of `scope` is also one of `wider` (ADR-0010 PE-4). */
const covers = (wider: VersionSummary['scope'], scope: VersionSummary['scope']): boolean =>
  (wider.trade === undefined || wider.trade === scope.trade) &&
  LEVELS.every(
    (level) =>
      wider.geography[level] === undefined || wider.geography[level] === scope.geography[level],
  );

export type NextStep = 'set' | 'ready' | 'approve' | 'start' | 'wait';

export interface PriceRow {
  readonly key: string;
  readonly node: ScopeNode;
  readonly trade: string;
  readonly place: string;
  /** The version in force now. */
  readonly current: PricedVersion | undefined;
  /** The narrowest price in force of a wider row: it counts here when `current` is absent. */
  readonly wider: WiderPrice | undefined;
  /** Activated, and its start is still to come. */
  readonly upcoming: PricedVersion | undefined;
  /** Not in force yet, the newest first. */
  readonly pending: readonly PricedVersion[];
  /** In force once and no more, the newest first: what a person can go back to. */
  readonly earlier: readonly PricedVersion[];
  readonly next: NextStep;
}

const NEXT: Readonly<Record<string, NextStep>> = Object.freeze({
  DRAFT: 'ready',
  VALIDATED: 'approve',
  APPROVED: 'start',
});

const numberOf = (version: VersionSummary): number => Number(version.policy_version.slice(1));

/** Whether the version still says something: waiting, in force, or starting later. */
export const isLive = (version: VersionSummary, now: number): boolean =>
  version.state === 'ACTIVE'
    ? ['in_force', 'not_started'].includes(periodOf(version, now))
    : version.state !== 'RETIRED';

/**
 * One row for each trade and place that has or had a price, and always one for each active trade
 * everywhere, so a trade without a lowest price is seen, also when a single place has one. Trades by name, "everywhere" before a single place, and
 * the prices for every trade last.
 */
export function rowsOf(
  versions: readonly PricedVersion[],
  trades: readonly TradeName[],
  placeNames: ReadonlyMap<string, string>,
  now: number,
): readonly PriceRow[] {
  const groups = new Map<
    string,
    { node: ScopeNode; scope: VersionSummary['scope']; versions: PricedVersion[] }
  >();
  for (const version of versions) {
    // a draft that was thrown away says nothing about its place
    if (!isLive(version, now) && version.activated_at === null) continue;
    const node = nodeOf(version.scope);
    const key = rowKey(node);
    const group = groups.get(key) ?? { node, scope: version.scope, versions: [] };
    group.versions.push(version);
    groups.set(key, group);
  }
  for (const trade of trades) {
    const node = { trade: trade.id };
    if (trade.active && !groups.has(rowKey(node))) {
      groups.set(rowKey(node), { node, scope: { geography: {}, ...node }, versions: [] });
    }
  }
  const nameOf = (id: string | undefined): string => {
    if (id === undefined) return 'Every trade';
    const trade = trades.find((one) => one.id === id);
    if (trade === undefined) return 'A trade whose name could not be read';
    return trade.active ? trade.label : `${trade.label} (no longer offered)`;
  };
  const inForce = versions.filter(
    (one) => one.state === 'ACTIVE' && periodOf(one, now) === 'in_force',
  );
  const widerOf = (key: string, scope: VersionSummary['scope']): WiderPrice | undefined => {
    // the server keeps one of them the narrowest in both trade and place (PE-7), so the sum tells it
    const rank = (one: PricedVersion) => depth(one.scope) + Number(one.scope.trade !== undefined);
    const [version] = inForce
      .filter((one) => rowKey(nodeOf(one.scope)) !== key && covers(one.scope, scope))
      .sort((a, b) => rank(b) - rank(a));
    if (version === undefined) return undefined;
    const node = nodeOf(version.scope);
    const trade = nameOf(node.trade);
    const samePlace = depth(version.scope) === depth(scope);
    return { version, from: samePlace ? trade : `${trade}, ${placeText(node, placeNames)}` };
  };
  return [...groups.entries()]
    .map(([key, group]): PriceRow => {
      const newest = [...group.versions].sort((a, b) => numberOf(b) - numberOf(a));
      const inPeriod = (period: string) =>
        newest.find((one) => one.state === 'ACTIVE' && periodOf(one, now) === period);
      const pending = newest.filter((one) => one.state !== 'ACTIVE' && one.state !== 'RETIRED');
      const upcoming = inPeriod('not_started');
      return {
        key,
        node: group.node,
        trade: nameOf(group.node.trade),
        place: placeText(group.node, placeNames),
        current: inPeriod('in_force'),
        wider: widerOf(key, group.scope),
        upcoming,
        pending,
        earlier: newest.filter((one) => !isLive(one, now)),
        next:
          pending[0] !== undefined
            ? (NEXT[pending[0].state] ?? 'wait')
            : upcoming === undefined
              ? 'set'
              : 'wait',
      };
    })
    .sort(
      (a, b) =>
        Number(a.node.trade === undefined) - Number(b.node.trade === undefined) ||
        a.trade.localeCompare(b.trade, 'en') ||
        Number(a.place !== 'Everywhere') - Number(b.place !== 'Everywhere') ||
        a.place.localeCompare(b.place, 'en'),
    );
}
