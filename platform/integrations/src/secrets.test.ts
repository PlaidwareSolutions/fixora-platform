import { SecretValue } from '@fixora/platform-config';
import { inspect } from 'node:util';
import { describe, expect, test } from 'vitest';

import {
  INTEGRATION_SECRET_VARIABLE_PATTERN,
  isIntegrationSecretVariable,
  resolveIntegrationSecret,
} from './secrets.js';

/** FIX-ECO-006 plan D-10; OD-W10-06 A: a secret by variable name, never a platform secret. */
const VALUE = 'eco006-resolved-secret-0123456789abcdef0123';

describe('resolveIntegrationSecret', () => {
  test('reads a variable of the INTEGRATION_SECRET_ format as a SecretValue', () => {
    const secret = resolveIntegrationSecret(
      { INTEGRATION_SECRET_SCRIPTED_OUTBOUND: VALUE },
      'INTEGRATION_SECRET_SCRIPTED_OUTBOUND',
    );
    expect(secret).toBeInstanceOf(SecretValue);
    expect(secret?.reveal()).toBe(VALUE);
    expect(`${String(secret)} ${JSON.stringify({ secret })} ${inspect(secret)}`).not.toContain(
      VALUE,
    );
  });

  test('a name outside the format can never be read, platform secrets included', () => {
    const environment = {
      DATABASE_URL: VALUE,
      AUTH_PROVIDER_SECRET: VALUE,
      INTEGRATION_SECRET_: VALUE,
    };
    for (const name of [
      'DATABASE_URL',
      'AUTH_PROVIDER_SECRET',
      'INTEGRATION_SECRET_',
      'integration_secret_x',
      'INTEGRATION_SECRET_A__B',
      `INTEGRATION_SECRET_${'A'.repeat(120)}`,
      'INTEGRATION_SECRET_A-B',
    ]) {
      expect(() => resolveIntegrationSecret(environment, name), name).toThrow(TypeError);
    }
  });

  test('an unset or empty variable is undefined (a SECRET_UNAVAILABLE refusal for the caller)', () => {
    expect(resolveIntegrationSecret({}, 'INTEGRATION_SECRET_X')).toBeUndefined();
    expect(
      resolveIntegrationSecret({ INTEGRATION_SECRET_X: '' }, 'INTEGRATION_SECRET_X'),
    ).toBeUndefined();
    expect(
      resolveIntegrationSecret(
        Object.create({ INTEGRATION_SECRET_X: VALUE }) as Record<string, string>,
        'INTEGRATION_SECRET_X',
      ),
    ).toBeUndefined();
  });

  test('a value shorter than the minimum is refused, naming the variable and never the value', () => {
    let message = '';
    try {
      resolveIntegrationSecret({ INTEGRATION_SECRET_X: 'too-short-value' }, 'INTEGRATION_SECRET_X');
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/INTEGRATION_SECRET_X must hold at least 32 bytes/);
    expect(message).not.toContain('too-short-value');
  });

  test('the pattern is the FIX-ECO-001 variable_name format (ECO-001 plan D-7)', () => {
    expect(INTEGRATION_SECRET_VARIABLE_PATTERN.source).toBe(
      '^INTEGRATION_SECRET_[A-Z0-9]+(?:_[A-Z0-9]+)*$',
    );
    expect(isIntegrationSecretVariable('INTEGRATION_SECRET_ACME_OUTBOUND_1')).toBe(true);
  });
});
