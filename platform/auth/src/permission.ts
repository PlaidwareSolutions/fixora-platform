import { isRecord } from '@fixora/shared-types';

/**
 * Implementation safety bounds for a permission declaration. They protect every consumer (a log
 * line, an audit row, an administration screen) from unbounded input and are not business,
 * security or API policy: no source fixes a permission vocabulary or grammar.
 */
export const MAX_PERMISSION_KEY_LENGTH = 128;
const MAX_OWNER_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 512;

/** Lowercase dotted segments, at least two: `<area>.<action>` or deeper, for example `fixture.widget.update`. */
const PERMISSION_KEY = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;

const CONTROL_CHARACTER = /\p{Cc}/u;

/**
 * One permission, declared once by the requirement or domain that owns the action it protects
 * (FIX-PLAT-005), the way an error is declared once with `defineError`. Permissions are finer
 * grained than role names (Initial Deployment Specification section 28); which roles, memberships
 * or relationships grant a permission is Customer & Identity data that an `Authorizer`
 * implementation reads, never something declared here. This package declares no business
 * permission.
 */
export interface PermissionDefinition {
  /** The stable identifier, for example `fixture.widget.update`. */
  readonly key: string;
  /** The owning requirement or domain label. */
  readonly owner: string;
  /** What holding the permission allows, for documentation and later administration. */
  readonly description: string;
}

/** Every definition `definePermission` produced; `authorize` accepts nothing else. */
const declared = new WeakSet<object>();

export function isPermissionKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_PERMISSION_KEY_LENGTH &&
    PERMISSION_KEY.test(value)
  );
}

function isBoundedText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= max &&
    !CONTROL_CHARACTER.test(value)
  );
}

/**
 * Declares a permission. A mistaken declaration is a programming error of its owner and fails at
 * module load with a `TypeError` naming the rule broken. The result is a frozen copy carrying the
 * three fields only.
 */
export function definePermission(input: PermissionDefinition): PermissionDefinition {
  if (!isRecord(input)) throw new TypeError('definePermission: input must be an object');
  if (!isPermissionKey(input.key)) {
    throw new TypeError(
      `definePermission: key must be lowercase dotted segments (letters, digits, "-"), at least two, of at most ${String(MAX_PERMISSION_KEY_LENGTH)} characters`,
    );
  }
  if (!isBoundedText(input.owner, MAX_OWNER_LENGTH)) {
    throw new TypeError(
      `definePermission: owner must be non-blank text without control characters of at most ${String(MAX_OWNER_LENGTH)} characters`,
    );
  }
  if (!isBoundedText(input.description, MAX_DESCRIPTION_LENGTH)) {
    throw new TypeError(
      `definePermission: description must be non-blank text without control characters of at most ${String(MAX_DESCRIPTION_LENGTH)} characters`,
    );
  }
  const definition: PermissionDefinition = Object.freeze({
    key: input.key,
    owner: input.owner,
    description: input.description,
  });
  declared.add(definition);
  return definition;
}

/**
 * True only for a definition `definePermission` produced: an ad-hoc string or a hand-built object
 * with the same fields is refused, so every permission `authorize` sees was declared by an owner.
 */
export function isPermissionDefinition(value: unknown): value is PermissionDefinition {
  return typeof value === 'object' && value !== null && declared.has(value);
}
