import { describe, expect, test } from 'vitest';

import {
  BROWSER_SIGN_IN_ALERTS,
  BROWSER_SIGN_IN_APPS,
  readBrowserSignInReport,
} from './browser-sign-in.js';

describe('a report of a failed browser sign-in (G-PROD-006-4)', () => {
  const report = { app: 'homeowner', step: 'code_send', kind: 'unavailable' };

  test('three listed words are read, and nothing is carried over from the body', () => {
    const read = readBrowserSignInReport(report);
    expect(read).toEqual(report);
    expect(read).not.toBe(report);
  });

  test.each([
    ['nothing', undefined],
    ['null', null],
    ['a list', [report]],
    ['a word', 'unavailable'],
    ['a missing field', { app: 'homeowner', kind: 'unavailable' }],
    ['one field more', { ...report, email: 'needle@example.test' }],
    ['one field more, named after a person', { ...report, 'needle@example.test': true }],
    ['a staff app', { ...report, app: 'operations' }],
    ['a word in another case', { ...report, kind: 'UNAVAILABLE' }],
    ['a word in a list', { ...report, kind: ['unavailable'] }],
    ['a name of the prototype', { ...report, kind: 'toString' }],
    ['a wrong code, which is ordinary', { ...report, step: 'code_confirm', kind: 'invalid' }],
    ['a refused sending at another step', { ...report, step: 'password', kind: 'send_refused' }],
  ])('%s is refused', (_what, body) => {
    expect(readBrowserSignInReport(body)).toBeUndefined();
  });

  test('each app has one record of its own', () => {
    expect(Object.keys(BROWSER_SIGN_IN_ALERTS)).toEqual([...BROWSER_SIGN_IN_APPS]);
    const alerts = Object.values(BROWSER_SIGN_IN_ALERTS);
    expect(new Set(alerts.map((alert) => alert.jobId)).size).toBe(alerts.length);
    expect(new Set(alerts.map((alert) => alert.jobType)).size).toBe(alerts.length);
  });
});
