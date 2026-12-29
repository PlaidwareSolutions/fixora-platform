import { type ScopeKind, type ScopeText, TRADE_TO_CHOOSE } from './scope';
import {
  DECISION_REFERENCE,
  EMPTY_FIELD,
  type FieldText,
  MAX_DECISION,
  MAX_LIST,
  MAX_STRING,
  type ParameterKind,
} from './values';

/**
 * A new draft authored from an earlier version (FIX-MGMT-014 D-5; OD-W8-22 A): the draft form filled
 * with that version's values and scope, so a rollback is a new version that goes through the whole
 * lifecycle, never an edit of the old one. Only what a field can hold exactly is copied: a value a
 * field cannot hold is left empty and named, never altered, and a market or region not offered is
 * left to choose. The window is not copied (it was that version's own). The server checks every value
 * again.
 */

export interface VersionSeed {
  readonly scope: ScopeText;
  readonly fields: Readonly<Record<string, FieldText>>;
  /** Declared parameters whose stored value no field can hold exactly: left empty. */
  readonly notCopied: readonly string[];
  /** Stored values of parameters the policy no longer declares: not sent. */
  readonly dropped: readonly string[];
  /** The stored market or region is not among those offered: left to choose. */
  readonly scopeToChoose: boolean;
  /** The stored trade is not among those offered: left to choose, never read as every trade. */
  readonly tradeToChoose: boolean;
}

const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max && !/[\r\n]/.test(value);

/** The field that holds `value` exactly, or `undefined` when none can. */
export function fieldOf(kind: ParameterKind, value: unknown): FieldText | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const { kind: tag, decision } = value as { kind?: unknown; decision?: unknown };
    return tag === 'unresolved' &&
      typeof decision === 'string' &&
      decision.length <= MAX_DECISION &&
      DECISION_REFERENCE.test(decision)
      ? { mode: 'unresolved', text: '', decision }
      : undefined;
  }
  switch (kind) {
    case 'number':
    case 'integer':
      // only what the field reads back as the same number: digits, an optional point and a sign
      return typeof value === 'number' &&
        /^-?\d+(\.\d+)?$/.test(String(value)) &&
        (kind === 'number' || Number.isSafeInteger(value))
        ? { ...EMPTY_FIELD, text: String(value) }
        : undefined;
    case 'boolean':
      return typeof value === 'boolean' ? { ...EMPTY_FIELD, text: String(value) } : undefined;
    case 'string':
      return isText(value, MAX_STRING) && value !== ''
        ? { ...EMPTY_FIELD, text: value }
        : undefined;
    case 'string-list':
      // one item per line: an empty item or one with a line break cannot be typed back
      return Array.isArray(value) &&
        value.length <= MAX_LIST &&
        value.every((item) => isText(item, MAX_STRING) && item !== '')
        ? { ...EMPTY_FIELD, text: (value as string[]).join('\n') }
        : undefined;
  }
}

/** The scope fields for a stored geography path: its deepest node. */
export function scopeFieldsOf(
  geography: {
    readonly country?: string;
    readonly state?: string;
    readonly market?: string;
    readonly service_region?: string;
  },
  offered: { readonly markets: ReadonlySet<string>; readonly regions: ReadonlySet<string> },
): { readonly scope: ScopeText; readonly toChoose: boolean } {
  const of = (kind: ScopeKind, node: string, list: ReadonlySet<string>) =>
    list.has(node)
      ? { scope: { kind, country: '', state: '', node, trade: '' }, toChoose: false }
      : { scope: { kind, country: '', state: '', node: '', trade: '' }, toChoose: true };
  if (geography.service_region !== undefined) {
    return of('service_region', geography.service_region, offered.regions);
  }
  if (geography.market !== undefined) return of('market', geography.market, offered.markets);
  if (geography.state !== undefined) {
    return {
      scope: {
        kind: 'state',
        country: geography.country ?? '',
        state: geography.state,
        node: '',
        trade: '',
      },
      toChoose: false,
    };
  }
  if (geography.country !== undefined) {
    return {
      scope: { kind: 'country', country: geography.country, state: '', node: '', trade: '' },
      toChoose: false,
    };
  }
  return {
    scope: { kind: 'global', country: '', state: '', node: '', trade: '' },
    toChoose: false,
  };
}

export function seedFromVersion(
  parameters: Readonly<Record<string, ParameterKind>>,
  version: {
    readonly values: Readonly<Record<string, unknown>>;
    readonly scope: {
      readonly geography: Parameters<typeof scopeFieldsOf>[0];
      readonly trade?: string;
    };
  },
  offered: Parameters<typeof scopeFieldsOf>[1] & { readonly trades?: ReadonlySet<string> },
): VersionSeed {
  const fields: Record<string, FieldText> = {};
  const notCopied: string[] = [];
  for (const [name, kind] of Object.entries(parameters)) {
    const field = Object.hasOwn(version.values, name)
      ? fieldOf(kind, version.values[name])
      : undefined;
    if (field === undefined) notCopied.push(name);
    fields[name] = field ?? EMPTY_FIELD;
  }
  const dropped = Object.keys(version.values).filter((name) => !Object.hasOwn(parameters, name));
  const { scope, toChoose } = scopeFieldsOf(version.scope.geography, offered);
  const { trade } = version.scope;
  const tradeToChoose = trade !== undefined && offered.trades?.has(trade) !== true;
  return Object.freeze({
    scope: { ...scope, trade: tradeToChoose ? TRADE_TO_CHOOSE : (trade ?? '') },
    fields: Object.freeze(fields),
    notCopied: Object.freeze(notCopied),
    dropped: Object.freeze(dropped),
    scopeToChoose: toChoose,
    tradeToChoose,
  });
}
