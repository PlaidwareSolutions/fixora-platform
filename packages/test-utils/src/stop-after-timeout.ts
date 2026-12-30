/**
 * @fixora/test-utils/stop-after-timeout: the Vitest setup file of every integration suite. Vitest
 * reports a test that reaches its time limit, but cannot stop it: it runs on beside the next test and
 * uses what that one has just set up (the scripted provider, the call list, the database), so the next
 * tests fail with wrong values that look like product faults. After a time-out the rest of the file is
 * therefore not run, and each such test says why. The timed-out test itself still fails the run.
 */
import { type TestContext, beforeEach } from 'vitest';

export const NOT_RUN_AFTER_TIMEOUT = 'not run because the one before timed out';

let previous: TestContext | undefined;
let timedOut = false;

// First of all `beforeEach` hooks (a setup file's come before the test file's own), so nothing new is
// set up for the test that is still running to pick up. Vitest aborts the signal of a test whose body
// or hook reached its time limit; it is read here, not in an `afterEach`, which would not run after a
// failing `afterEach` of the test file.
beforeEach((context) => {
  timedOut ||= previous?.signal.aborted === true;
  previous = context;
  if (timedOut) context.skip(NOT_RUN_AFTER_TIMEOUT);
});
