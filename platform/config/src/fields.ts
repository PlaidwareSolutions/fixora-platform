import type { SecretValue } from './secret.js';

/** Whether a value must be present, may be absent, or falls back to a declared default. */
export type Presence = 'required' | 'optional' | 'default';

export type FieldKind = 'string' | 'enum' | 'integer' | 'boolean';

export interface FieldOptions {
  /** What the value is for; shown in documentation and summaries. Never a value. */
  readonly description?: string;
  /** Requirement ID that owns the field, reported with every finding about it. */
  readonly owner?: string;
}

export interface IntegerOptions extends FieldOptions {
  /** Inclusive lower bound. */
  readonly min?: number;
  /** Inclusive upper bound. */
  readonly max?: number;
}

export type ParseOutcome<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

export interface FieldSpec<T, P extends Presence, S extends boolean> {
  readonly kind: FieldKind;
  readonly presence: P;
  readonly secret: S;
  readonly defaultValue: T | undefined;
  readonly description: string | undefined;
  readonly owner: string | undefined;
  /** The accepted shape in words, for findings and documentation. Never a value. */
  readonly expected: string;
  /** Turns the raw environment text into the typed value, or explains why it cannot. */
  readonly parse: (raw: string) => ParseOutcome<T>;
}

/**
 * One declared configuration key. Immutable: every modifier returns a new field. `T` is the loaded
 * type, `P` the presence and `S` whether the value is a secret.
 */
export class ConfigField<T, P extends Presence = 'required', S extends boolean = false> {
  readonly spec: FieldSpec<T, P, S>;

  constructor(spec: FieldSpec<T, P, S>) {
    this.spec = Object.freeze({ ...spec });
  }

  /** The key may be absent; the loaded value is then `undefined`. */
  optional(): ConfigField<T, 'optional', S> {
    return new ConfigField<T, 'optional', S>({
      ...this.spec,
      presence: 'optional',
      defaultValue: undefined,
    });
  }

  /** The key falls back to `value` when absent. Never use this for identity or secret fields. */
  withDefault(value: T): ConfigField<T, 'default', S> {
    return new ConfigField<T, 'default', S>({
      ...this.spec,
      presence: 'default',
      defaultValue: value,
    });
  }

  /**
   * The value is a secret: loaded as a `SecretValue`, redacted everywhere, and never accepted in
   * a public section.
   */
  secret(): ConfigField<T, P, true> {
    return new ConfigField<T, P, true>({ ...this.spec, secret: true });
  }
}

/** The loaded type of a field: `T`, wrapped in `SecretValue` for secrets, `| undefined` when optional. */
export type FieldValue<F> =
  F extends ConfigField<infer T, infer P, infer S>
    ? (S extends true ? SecretValue<T> : T) | (P extends 'optional' ? undefined : never)
    : never;

function ok<T>(value: T): ParseOutcome<T> {
  return { ok: true, value };
}

function fail<T>(reason: string): ParseOutcome<T> {
  return { ok: false, reason };
}

function required<T>(
  kind: FieldKind,
  expected: string,
  parse: (raw: string) => ParseOutcome<T>,
  options: FieldOptions,
): ConfigField<T> {
  return new ConfigField<T, 'required', false>({
    kind,
    presence: 'required',
    secret: false,
    defaultValue: undefined,
    description: options.description,
    owner: options.owner,
    expected,
    parse,
  });
}

/** Decimal integers only; no sign on zero, no leading zeros, no exponent, no separators. */
const INTEGER = /^(?:0|-?[1-9]\d*)$/;

function describeBounds(min: number | undefined, max: number | undefined): string {
  if (min !== undefined && max !== undefined) return ` between ${String(min)} and ${String(max)}`;
  if (min !== undefined) return ` of at least ${String(min)}`;
  if (max !== undefined) return ` of at most ${String(max)}`;
  return '';
}

/** Field constructors. Every field starts required and not secret. */
export const field = Object.freeze({
  /** Non-empty text. Whitespace-only text is rejected; otherwise the value is kept verbatim. */
  string(options: FieldOptions = {}): ConfigField<string> {
    return required(
      'string',
      'non-empty text',
      (raw) => (raw.trim() === '' ? fail('is empty or whitespace only') : ok(raw)),
      options,
    );
  },

  /** Exactly one of the listed values, compared case-sensitively. */
  enum<const V extends readonly [string, ...string[]]>(
    values: V,
    options: FieldOptions = {},
  ): ConfigField<V[number]> {
    const allowed: readonly V[number][] = Object.freeze([...values]);
    return required<V[number]>(
      'enum',
      `one of ${allowed.join(', ')}`,
      (raw) => {
        const match = allowed.find((value) => value === raw);
        return match === undefined ? fail('is not an allowed value') : ok(match);
      },
      options,
    );
  },

  /** A safe decimal integer, optionally bounded (inclusive). */
  integer(options: IntegerOptions = {}): ConfigField<number> {
    const { min, max } = options;
    return required(
      'integer',
      `an integer${describeBounds(min, max)}`,
      (raw) => {
        if (!INTEGER.test(raw)) return fail('is not an integer');
        const value = Number(raw);
        if (!Number.isSafeInteger(value)) return fail('is outside the safe integer range');
        if (min !== undefined && value < min) return fail('is below the minimum');
        if (max !== undefined && value > max) return fail('is above the maximum');
        return ok(value);
      },
      options,
    );
  },

  /** Exactly `true` or `false`. */
  boolean(options: FieldOptions = {}): ConfigField<boolean> {
    return required(
      'boolean',
      'true or false',
      (raw) => {
        if (raw === 'true') return ok(true);
        if (raw === 'false') return ok(false);
        return fail('is not true or false');
      },
      options,
    );
  },
});
