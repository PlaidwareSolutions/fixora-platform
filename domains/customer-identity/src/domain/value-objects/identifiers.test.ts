import { describe, expect, test } from 'vitest';

import { isSnakeKey, isUuid, isVersionIdentifier } from './identifiers.js';

describe('identifier shapes of the identity schema', () => {
  test('a uuid is lowercase canonical, as PostgreSQL returns it', () => {
    expect(isUuid('3f11deb8-70c5-46aa-8167-64685a2bc44b')).toBe(true);
    for (const value of [
      '3F11DEB8-70C5-46AA-8167-64685A2BC44B',
      '3f11deb870c546aa816764685a2bc44b',
      '',
      7,
    ]) {
      expect(isUuid(value)).toBe(false);
    }
  });

  test('a key is lowercase snake case of at most 64 characters', () => {
    for (const value of ['homeowner', 'platform_admin', 'ai_training_evaluation', 'a1_b2']) {
      expect(isSnakeKey(value)).toBe(true);
    }
    for (const value of [
      'Homeowner',
      'platform-admin',
      '_owner',
      'owner_',
      'a__b',
      '1st',
      `a${'b'.repeat(64)}`,
      null,
    ]) {
      expect(isSnakeKey(value)).toBe(false);
    }
  });

  test('a version identifier is non-blank, at most 64 characters, with no control character', () => {
    expect(isVersionIdentifier('2026-11-02')).toBe(true);
    for (const value of ['', '   ', 'v\u0000', 'x'.repeat(65), 3]) {
      expect(isVersionIdentifier(value)).toBe(false);
    }
  });
});
