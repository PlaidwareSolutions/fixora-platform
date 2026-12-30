import './stop-after-timeout.js';

import { afterAll, beforeEach, expect, test } from 'vitest';

// The third test is reported as skipped on purpose: that is what this file proves.
const ran: string[] = [];
const setUpFor: string[] = [];
beforeEach((context) => {
  setUpFor.push(context.task.name);
});
afterAll(() => {
  expect(ran).toEqual(['in time']);
  expect(setUpFor).toEqual(['in time', 'past its limit']);
});

test('in time', () => {
  ran.push('in time');
});

test.fails('past its limit', () => new Promise(() => undefined), 20);

test('after the time-out: neither set up nor run', () => {
  ran.push('after');
});
