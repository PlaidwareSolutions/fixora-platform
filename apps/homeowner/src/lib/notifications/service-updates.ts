import type { ParsedChoices } from '../preferences/read';

/**
 * Whether the server says "Service updates" is off for this person: it offers the choice, and no
 * channel has it on. Anything else (not offered, unreadable) is `false`, so the empty inbox says
 * nothing it was not told.
 */
export function serviceUpdatesOff(parsed: ParsedChoices): boolean {
  if (parsed.kind !== 'choices') return false;
  const offered = parsed.choices.filter((choice) => choice.topic === 'service_updates');
  return offered.length > 0 && offered.every((choice) => !choice.enabled);
}
