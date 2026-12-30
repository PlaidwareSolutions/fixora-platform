import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Database } from '@fixora/platform-database';
import { describe, expect, test, vi } from 'vitest';

import { isVersionIdentifier } from './identifiers.js';
import { VOICE_INPUT_WORDING_DRAFT } from './voice-input-wording.draft.js';
import { assertWordingVersion } from '../../application/commands/command-support.js';
import { createCustomerIdentityFacade } from '../../contracts/public.js';

/** FIX-ID-010 Primary Flow 1: the draft exists with a version and its mark, and nothing uses it. */
describe('the draft wording of the voice_input consent', () => {
  test('it has a version and is marked not for release', () => {
    expect(isVersionIdentifier(VOICE_INPUT_WORDING_DRAFT.version)).toBe(true);
    expect(VOICE_INPUT_WORDING_DRAFT.version).toContain('not-for-release');
    expect(VOICE_INPUT_WORDING_DRAFT.text.endsWith('(Placeholder)')).toBe(true);
  });

  test('no composition can name its version', () => {
    expect(() => assertWordingVersion(VOICE_INPUT_WORDING_DRAFT.version)).toThrow(TypeError);
    expect(assertWordingVersion('voice-input-test-1')).toBe('voice-input-test-1');
    expect(assertWordingVersion(undefined)).toBeUndefined();
    expect(() => assertWordingVersion('')).toThrow(TypeError);
    // the facade FIX-PLAT-012 asks refuses it as well, before any read
    const database = { transaction: vi.fn() } as unknown as Database;
    expect(() =>
      createCustomerIdentityFacade({
        database,
        voiceInputWordingVersion: VOICE_INPUT_WORDING_DRAFT.version,
      }),
    ).toThrow(/not marked not-for-release/);
  });

  test('no source file but the check above names the draft', () => {
    const source = fileURLToPath(new URL('../../', import.meta.url));
    const naming = readdirSync(source, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .filter((file) =>
        /VOICE_INPUT_WORDING_DRAFT|voice-input-wording\.draft/.test(
          readFileSync(join(source, file), 'utf8'),
        ),
      );
    // command-support takes the mark only, to refuse it
    expect(naming.sort()).toEqual([
      join('application', 'commands', 'command-support.ts'),
      join('domain', 'value-objects', 'voice-input-wording.draft.ts'),
    ]);
    expect(
      readFileSync(join(source, 'application/commands/command-support.ts'), 'utf8'),
    ).not.toContain('VOICE_INPUT_WORDING_DRAFT');
  });
});
