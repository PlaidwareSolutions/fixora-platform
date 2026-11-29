import type { InFlight } from '../notifications/actions';
import { formKey } from './confirm';
import type { RecordAction, RecordResult } from './send';

/**
 * The confirmed send as a plain function the screen calls (FIX-HO-016 plan D-11; the FIX-HO-017
 * `changeOnce` precedent), so the in-flight guard and the order of the steps are unit-tested
 * without a DOM library: one send per form at a time (a second tap in the same tick, or while that
 * form's send is in flight, does nothing and returns `false`). The result is applied only while the
 * screen is shown; a screen left meanwhile needs nothing, because the next visit reads afresh.
 */
export interface SendSteps {
  /** The send through the command book and its settled result. */
  readonly send: (action: RecordAction) => Promise<RecordResult>;
  readonly alive: () => boolean;
  /** The forms in flight changed (to disable their controls). */
  readonly sending: (keys: ReadonlySet<string>) => void;
  /** Before the send: clear the last outcome. */
  readonly begin: (action: RecordAction) => void;
  /** After the send, only while the screen is shown. */
  readonly settled: (action: RecordAction, result: RecordResult) => void;
}

export async function sendOnce(
  guard: InFlight,
  steps: SendSteps,
  action: RecordAction,
): Promise<boolean> {
  const key = formKey(action);
  if (!guard.start(key)) return false;
  steps.sending(guard.ids());
  steps.begin(action);
  let result: RecordResult;
  try {
    result = await steps.send(action);
  } finally {
    guard.finish(key);
  }
  if (!steps.alive()) return true;
  steps.sending(guard.ids());
  steps.settled(action, result);
  return true;
}
