import { isRecord } from '@fixora/shared-types';

/** Implementation safety bounds, not policy. */
export const MAX_FLAG_KEY_LENGTH = 64;
const MAX_OWNER_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 512;

/** Upper-snake-case, as the documents' examples (`NEW_SCOPE_CHANGE_UI`). */
const FLAG_KEY = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;
const CONTROL_CHARACTER = /\p{Cc}/u;

/**
 * A feature flag (FIX-PLAT-007): a release control that decides whether a piece of software
 * behaviour is available, never whether an actor is allowed to do something (Architecture
 * Constitution section 13). A declaration carries no default value: an unknown or failing flag is
 * off, by the resolver's one safety rule.
 */
export interface FlagDefinition {
  readonly key: string;
  /** The owning requirement or domain label. */
  readonly owner: string;
  readonly description: string;
}

const declared = new WeakSet<object>();

export function isFlagKey(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_FLAG_KEY_LENGTH && FLAG_KEY.test(value);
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
 * Declares a flag once, in the package of the domain or requirement that owns the behaviour it
 * gates. A mistaken declaration fails at module load with a `TypeError` naming the rule broken.
 */
export function defineFlag(input: FlagDefinition): FlagDefinition {
  if (!isRecord(input)) throw new TypeError('defineFlag: input must be an object');
  if (!isFlagKey(input.key)) {
    throw new TypeError(
      `defineFlag: key must be upper-snake-case of at most ${String(MAX_FLAG_KEY_LENGTH)} characters`,
    );
  }
  if (!isBoundedText(input.owner, MAX_OWNER_LENGTH)) {
    throw new TypeError('defineFlag: owner must be non-blank text of at most 64 characters');
  }
  if (!isBoundedText(input.description, MAX_DESCRIPTION_LENGTH)) {
    throw new TypeError('defineFlag: description must be non-blank text of at most 512 characters');
  }
  if ('default' in input || 'defaultValue' in input || 'enabled' in input) {
    throw new TypeError(
      'defineFlag: a flag declaration carries no default; an unknown flag resolves off',
    );
  }
  const definition: FlagDefinition = Object.freeze({
    key: input.key,
    owner: input.owner,
    description: input.description,
  });
  declared.add(definition);
  return definition;
}

/** True only for a definition `defineFlag` produced. */
export function isFlagDefinition(value: unknown): value is FlagDefinition {
  return typeof value === 'object' && value !== null && declared.has(value);
}
