import { type IdentifierType, identifierError } from './equipment';

export type Identifiers = Readonly<Record<IdentifierType, string>>;

export const IDENTIFIER_TYPES = ['model', 'serial'] as const;

/** The recorded values as the form shows them; nothing recorded is an empty field. */
export function identifiersOf(recorded: {
  readonly model: string | null;
  readonly serial: string | null;
}): Identifiers {
  return { model: recorded.model ?? '', serial: recorded.serial ?? '' };
}

/** What cannot be sent: the server keeps every value it holds and has no way to empty one. */
export function identifierEditErrors(
  recorded: Identifiers,
  typed: Identifiers,
): Partial<Record<IdentifierType, string>> {
  const errors: Partial<Record<IdentifierType, string>> = {};
  for (const type of IDENTIFIER_TYPES) {
    const error =
      typed[type].trim() === '' && recorded[type] !== ''
        ? 'A recorded number can be corrected, not removed.'
        : identifierError(typed[type]);
    if (error !== undefined) errors[type] = error;
  }
  return errors;
}

/** The values to send, in the order they are sent: only what differs from the record. */
export function changedIdentifiers(
  recorded: Identifiers,
  typed: Identifiers,
): readonly IdentifierType[] {
  return IDENTIFIER_TYPES.filter((type) => {
    const value = typed[type].trim();
    return value !== '' && value !== recorded[type];
  });
}
