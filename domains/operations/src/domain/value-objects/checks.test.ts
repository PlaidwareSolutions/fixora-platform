import { describe, expect, test } from 'vitest';

import {
  MAX_NOTE_LENGTH,
  assertThat,
  isCode,
  isDate,
  isNoteText,
  isRunbookPath,
  isUuid,
  isVersionNumber,
} from './checks.js';

describe('the input checks (FIX-OPS-001 D-21)', () => {
  test('uuids are lower-case and complete', () => {
    expect(isUuid('0b2a5f0e-3f65-4c34-9c4e-0f9d6f0b9a11')).toBe(true);
    expect(isUuid('0B2A5F0E-3F65-4C34-9C4E-0F9D6F0B9A11')).toBe(false);
    expect(isUuid('0b2a5f0e')).toBe(false);
    expect(isUuid(7)).toBe(false);
  });

  test('codes are upper-case snake case of at most 64 characters', () => {
    expect(isCode('MANUAL_DISPATCH')).toBe(true);
    expect(isCode('A'.repeat(64))).toBe(true);
    expect(isCode('A'.repeat(65))).toBe(false);
    expect(isCode('manual_dispatch')).toBe(false);
    expect(isCode('1ABC')).toBe(false);
    expect(isCode('')).toBe(false);
  });

  test('versions are positive safe integers; dates are valid and finite', () => {
    expect(isVersionNumber(1)).toBe(true);
    expect(isVersionNumber(0)).toBe(false);
    expect(isVersionNumber(1.5)).toBe(false);
    expect(isDate(new Date('2026-11-28T00:00:00Z'))).toBe(true);
    expect(isDate(new Date('nope'))).toBe(false);
    expect(isDate('2026-11-28')).toBe(false);
  });

  test('note text: 1 to 4000 code points, a non-whitespace character, tab and line breaks only', () => {
    expect(isNoteText('Called the homeowner.\nNo answer.\tRetry tomorrow.\r\n')).toBe(true);
    // the bound is pinned to its literal, the CHECK of the migration (FIX-OPS-001 D-21)
    expect(MAX_NOTE_LENGTH).toBe(4000);
    expect(isNoteText('é'.repeat(4000))).toBe(true);
    expect(isNoteText('é'.repeat(4001))).toBe(false);
    expect(isNoteText('   \n\t ')).toBe(false);
    expect(isNoteText('')).toBe(false);
    expect(isNoteText('bell\u0007')).toBe(false);
    expect(isNoteText('nul\u0000')).toBe(false);
    expect(isNoteText(42)).toBe(false);
  });

  test('runbook paths name a runbook in the repository, never a link', () => {
    expect(isRunbookPath('docs/runbooks/staff-script.md')).toBe(true);
    expect(isRunbookPath('docs/runbooks/account-erasure.md')).toBe(true);
    expect(isRunbookPath('https://example.com/runbook.md')).toBe(false);
    expect(isRunbookPath('docs/runbooks/../secrets.md')).toBe(false);
    expect(isRunbookPath('docs/runbooks/Staff-Script.md')).toBe(false);
    expect(isRunbookPath(`docs/runbooks/${'a'.repeat(200)}.md`)).toBe(false);
  });

  test('a failed check names the operation and field, never the value', () => {
    expect(() => {
      assertThat(false, 'addNote', 'bodyText', 'note text');
    }).toThrow('addNote: bodyText must be note text');
  });
});
