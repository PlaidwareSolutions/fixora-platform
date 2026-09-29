import { describe, expect, test } from 'vitest';

import { CONFIG_CODES, ConfigError, type ConfigFinding, formatFinding } from './error.js';

const missing: ConfigFinding = {
  code: 'CONFIG_MISSING',
  section: 'runtime',
  key: 'APP_ENV',
  message: 'required; expected one of development, staging, production',
  owner: 'FIX-PLAT-001',
};

const invalid: ConfigFinding = {
  code: 'CONFIG_INVALID',
  section: 'database',
  key: 'POOL_SIZE',
  message: 'is not an integer; expected an integer between 1 and 100',
  owner: undefined,
};

describe('ConfigError', () => {
  test('the codes are stable and frozen', () => {
    expect(CONFIG_CODES).toEqual([
      'CONFIG_MISSING',
      'CONFIG_INVALID',
      'CONFIG_DUPLICATE_KEY',
      'CONFIG_DUPLICATE_SECTION',
      'CONFIG_PUBLIC_KEY_PREFIX',
      'CONFIG_PUBLIC_SECRET',
      'CONFIG_SERVER_KEY_PUBLIC',
    ]);
    expect(Object.isFrozen(CONFIG_CODES)).toBe(true);
  });

  test('formats one finding as code, location, message and owner', () => {
    expect(formatFinding(missing)).toBe(
      'CONFIG_MISSING [runtime.APP_ENV]: required; expected one of development, staging, production (owner FIX-PLAT-001)',
    );
    expect(formatFinding(invalid)).toBe(
      'CONFIG_INVALID [database.POOL_SIZE]: is not an integer; expected an integer between 1 and 100',
    );
  });

  test('carries every finding and lists them all in the message', () => {
    const error = new ConfigError([missing, invalid]);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('ConfigError');
    expect(error.findings).toEqual([missing, invalid]);
    expect(error.message).toBe(
      [
        'configuration invalid (2 findings)',
        `  ${formatFinding(missing)}`,
        `  ${formatFinding(invalid)}`,
      ].join('\n'),
    );
  });

  test('uses the singular for one finding', () => {
    expect(new ConfigError([missing]).message).toMatch(/^configuration invalid \(1 finding\)\n/);
  });

  test('findings are frozen copies', () => {
    const error = new ConfigError([missing]);
    expect(Object.isFrozen(error.findings)).toBe(true);
    expect(error.findings.every((finding) => Object.isFrozen(finding))).toBe(true);
    expect(error.findings[0]).not.toBe(missing);
  });
});
