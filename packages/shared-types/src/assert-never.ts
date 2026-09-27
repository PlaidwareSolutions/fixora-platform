/**
 * Exhaustiveness guard for switch statements over unions and state machines. Reaching it is a
 * programming error: a case was added to the union but not handled.
 */
export function assertNever(value: never, message = 'Unhandled value'): never {
  throw new Error(`${message}: ${String(value)}`);
}
