import { describe, expect, test } from 'vitest';

import { LOG_LEVELS, isLogLevel, levelRank } from './levels.js';

describe('log levels (S-5)', () => {
  test('are exactly debug, info, warn and error, frozen, in severity order', () => {
    expect(LOG_LEVELS).toEqual(['debug', 'info', 'warn', 'error']);
    expect(Object.isFrozen(LOG_LEVELS)).toBe(true);
    expect(levelRank('debug')).toBeLessThan(levelRank('info'));
    expect(levelRank('info')).toBeLessThan(levelRank('warn'));
    expect(levelRank('warn')).toBeLessThan(levelRank('error'));
  });

  test('isLogLevel accepts the four names only, case-sensitively', () => {
    for (const level of LOG_LEVELS) expect(isLogLevel(level)).toBe(true);
    for (const value of ['WARN', 'fatal', 'trace', '', 1, null, undefined, {}]) {
      expect(isLogLevel(value)).toBe(false);
    }
  });
});
