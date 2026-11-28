import type { Change } from './change';
import { type Choice, choiceKey } from './read';

/**
 * The in-place confirm state (FIX-HO-017 Part 2, plan D-20): it names the choice and the value it
 * would set, and it holds only while the server's latest read still lists that choice at the other
 * value and, for switching on, still says it can be switched on. Nothing here decides what the
 * server allows: it only refuses to send a change the page no longer shows.
 */
export type Confirming = Change;

export function confirmHolds(
  confirming: Confirming,
  choices: readonly Choice[] | undefined,
): boolean {
  if (choices === undefined) return false;
  const current = choices.find((c) => choiceKey(c) === choiceKey(confirming));
  if (current === undefined) return false;
  if (current.enabled === confirming.enabled) return false;
  return confirming.enabled ? current.canEnable : true;
}

/** The change a control offers for a choice, or undefined when it offers none (D-16, D-17). */
export function offeredChange(choice: Choice): Change | undefined {
  if (choice.enabled) return { channel: choice.channel, topic: choice.topic, enabled: false };
  if (choice.canEnable) return { channel: choice.channel, topic: choice.topic, enabled: true };
  return undefined;
}
