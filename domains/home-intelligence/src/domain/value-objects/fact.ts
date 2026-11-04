import { CONTROL_CHARACTER, isPlainText, isWellFormedText } from './identifiers.js';

/**
 * The subject, attribute and value of a fact (FIX-HOME-001 decisions D6 and D7), with the rules of
 * `facts_subject_check`, `facts_attribute_check` and `facts_value_check`. A fact hangs off the
 * property, one of its systems or one of its equipment items, never a person (FD-14 statements 2
 * and 6). Fact values are CONFIDENTIAL: a violation names the field, never the value.
 */
export const SUBJECT_TYPES = Object.freeze(['property', 'system', 'equipment'] as const);

export type SubjectType = (typeof SUBJECT_TYPES)[number];

export type FactSubject =
  | { readonly type: 'property' }
  | { readonly type: 'system'; readonly systemId: string }
  | { readonly type: 'equipment'; readonly equipmentId: string };

/** The longest attribute key stored. */
export const MAX_ATTRIBUTE_LENGTH = 64;

/**
 * Dotted lower-case snake-case segments: `year_built`, `identifier.serial`. A key, never text. No
 * segment ends with an underscore or holds two in a row (`year_`, `a__b`): the same rule as the
 * `attribute` pattern of the registered fact-event schemas (FIX-HOME-004 review R3), so every
 * stored fact can be disputed or superseded. The database check (migration 0008) is looser; this
 * domain rule is the gate every write passes.
 */
export const ATTRIBUTE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:_[a-z0-9]+)*)*$/;

export function isAttribute(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_ATTRIBUTE_LENGTH && ATTRIBUTE.test(value);
}

/** The attribute of the origin fact each new system and equipment item is created with (D6). */
export const CATEGORY_ATTRIBUTE = 'category';

/** Equipment identifier types (D7); `equipment_identifiers_identifier_type_check`. */
export const IDENTIFIER_TYPES = Object.freeze(['model', 'serial'] as const);

export type IdentifierType = (typeof IDENTIFIER_TYPES)[number];

export function isIdentifierType(value: unknown): value is IdentifierType {
  return typeof value === 'string' && (IDENTIFIER_TYPES as readonly string[]).includes(value);
}

/** The attribute of the fact whose typed value an identifier of that type is. */
export function identifierAttribute(type: IdentifierType): string {
  return `identifier.${type}`;
}

/** The identifier type an attribute names, or `undefined` for any other attribute. */
export function identifierTypeOf(attribute: string): IdentifierType | undefined {
  const type = attribute.startsWith('identifier.') ? attribute.slice('identifier.'.length) : '';
  return isIdentifierType(type) ? type : undefined;
}

/** The longest identifier value stored (a model or serial number). */
export const MAX_IDENTIFIER_LENGTH = 128;

export function isIdentifierValue(value: unknown): value is string {
  return isPlainText(value, MAX_IDENTIFIER_LENGTH);
}

/** A JSON scalar; `null` exactly for the identifier attributes, whose value is the identifier row. */
export type FactValue = string | number | boolean | null;

/** The longest string value stored. */
export const MAX_FACT_STRING_LENGTH = 256;

/** True when `value` may be stored as the value of a fact with this attribute (D6, D7). */
export function isFactValueFor(attribute: string, value: unknown): value is FactValue {
  if (identifierTypeOf(attribute) !== undefined) return value === null;
  if (typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  // a string value may be blank or padded: it is stored as given, so it must be well-formed
  return (
    typeof value === 'string' &&
    value.length <= MAX_FACT_STRING_LENGTH &&
    isWellFormedText(value) &&
    !CONTROL_CHARACTER.test(value)
  );
}

/** True when `value` is a well-formed subject whose ids pass `isId`. */
export function isFactSubject(
  value: unknown,
  isId: (id: unknown) => boolean,
): value is FactSubject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  switch (v.type) {
    case 'property':
      return v.systemId === undefined && v.equipmentId === undefined;
    case 'system':
      return isId(v.systemId) && v.equipmentId === undefined;
    case 'equipment':
      return isId(v.equipmentId) && v.systemId === undefined;
    default:
      return false;
  }
}

/** The longest dispute reason key stored (FIX-HOME-003 D6). */
export const MAX_REASON_CODE_LENGTH = 64;

/**
 * A dispute reason is a lower-case snake-case key of FIX-HOME-002's vocabulary, never free text
 * (FIX-HOME-003 D6), so no note about a person can enter a record that is never deleted;
 * `fact_disputes_reason_code_check`.
 */
export const REASON_CODE = /^[a-z][a-z0-9_]*$/;

export function isReasonCode(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === 'string' && value.length <= MAX_REASON_CODE_LENGTH && REASON_CODE.test(value))
  );
}
