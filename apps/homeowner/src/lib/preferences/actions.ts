import type { InFlight } from '../notifications/actions';
import type { Change, ChangeResult } from './change';
import { choiceKey } from './read';

/**
 * The confirmed change as a plain function the screen calls (FIX-HO-017 Part 2, plan D-21), so the
 * in-flight guard and the order of the steps are unit-tested without a DOM library: one send per
 * choice at a time (a second tap in the same tick, or while that choice's send is in flight, does
 * nothing and returns `false`). Once the server answered, the result is applied only while the
 * screen is shown; a screen left meanwhile needs nothing, because the next visit reads afresh.
 */
export interface ChangeSteps {
  /** The send through the command book and its settled result. */
  readonly send: (change: Change) => Promise<ChangeResult>;
  /** Whether the screen is still shown. */
  readonly alive: () => boolean;
  /** The choices in flight changed (to disable their controls). */
  readonly sending: (keys: ReadonlySet<string>) => void;
  /** Before the send: clear the outcome and this choice's failure. */
  readonly begin: (change: Change) => void;
  /** After the send, only while the screen is shown. */
  readonly settled: (change: Change, result: ChangeResult) => void;
}

export async function changeOnce(
  guard: InFlight,
  steps: ChangeSteps,
  change: Change,
): Promise<boolean> {
  const key = choiceKey(change);
  if (!guard.start(key)) return false;
  steps.sending(guard.ids());
  steps.begin(change);
  let result: ChangeResult;
  try {
    result = await steps.send(change);
  } finally {
    guard.finish(key);
  }
  if (!steps.alive()) return true;
  steps.sending(guard.ids());
  steps.settled(change, result);
  return true;
}
