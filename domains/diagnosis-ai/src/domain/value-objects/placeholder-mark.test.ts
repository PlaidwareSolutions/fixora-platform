import { describe, expect, test } from 'vitest';

import { PLACEHOLDER_MARK, draft, withoutMark } from './placeholder-mark.js';

describe('the draft mark (owner decision 2026-12-26)', () => {
  test('is added at the end, and taken off again only there', () => {
    expect(draft('A sentence.')).toBe(`A sentence. ${PLACEHOLDER_MARK}`);
    expect(withoutMark(draft('A sentence.'))).toBe('A sentence.');
    expect(withoutMark('A sentence.')).toBe('A sentence.');
    expect(withoutMark(`${PLACEHOLDER_MARK} first`)).toBe(`${PLACEHOLDER_MARK} first`);
  });
});
