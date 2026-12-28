import type { ApiFailure } from '@fixora/api-client';

import { type IdentifierType, identifierError } from './equipment';

export type Identifiers = Readonly<Record<IdentifierType, string>>;

export const IDENTIFIER_TYPES = ['model', 'serial'] as const;

/** Whether two values are the same number as the server records it. */
export const sameNumber = (a: string, b: string): boolean => a.trim() === b.trim();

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

/**
 * What became of the numbers when one was saved and the next was not. A server's refusal is a no. A
 * lost answer, or an earlier try the server still works on, may yet be saved: only not confirmed.
 */
export function partlySaved(
  label: Readonly<Record<IdentifierType, string>>,
  saved: readonly IdentifierType[],
  failed: IdentifierType,
  failure: ApiFailure,
): string | undefined {
  const done = saved.filter((type) => type !== failed).map((type) => label[type]);
  if (done.length === 0) return undefined;
  const refused =
    failure.kind === 'api' &&
    failure.status < 500 &&
    failure.code !== 'IDEMPOTENCY_REQUEST_IN_PROGRESS';
  return `${done.join(' and ')} saved. ${label[failed]} ${refused ? 'was not' : 'is not confirmed yet'}.`;
}
