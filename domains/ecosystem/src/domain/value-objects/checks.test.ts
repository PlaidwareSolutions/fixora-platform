import { describe, expect, test } from 'vitest';

import {
  isDisplayName,
  isEndpointUrl,
  isExternalToken,
  isLabel,
  isVariableName,
} from './checks.js';

/** FIX-ECO-001 decisions D-7, D-8, D-21: the input rules the migration's CHECKs repeat. */
describe('FIX-ECO-001: input checks', () => {
  test('a credential reference is an INTEGRATION_SECRET_ variable name and nothing else (D-7, D-16)', () => {
    expect(isVariableName('INTEGRATION_SECRET_SCRIPTED_PARTNER_OUT')).toBe(true);
    expect(isVariableName(`INTEGRATION_SECRET_${'A'.repeat(45)}`)).toBe(true);
    for (const refused of [
      'DATABASE_URL',
      'AUTH_PROVIDER_SECRET',
      'PAYMENT_WEBHOOK_SECRET',
      'INTEGRATION_SECRET_',
      'INTEGRATION_SECRET__DOUBLE',
      'INTEGRATION_SECRET_TRAILING_',
      'integration_secret_lower',
      'INTEGRATION_SECRET_c2VjcmV0',
      'INTEGRATION_SECRET_ABC+/=',
      'INTEGRATION_SECRET_WITH SPACE',
      // a 256-bit secret in upper-case hex after the prefix is too long to be a name (review D5)
      `INTEGRATION_SECRET_${'AB12'.repeat(16)}`,
      `INTEGRATION_SECRET_${'A'.repeat(46)}`,
    ]) {
      expect(isVariableName(refused), refused).toBe(false);
    }
  });

  test('a stored endpoint is https with no user information, query or fragment (D-8)', () => {
    expect(isEndpointUrl('https://receiver.example/hooks/fixora')).toBe(true);
    expect(isEndpointUrl('https://receiver.example:443/hooks')).toBe(true);
    expect(isEndpointUrl('https://receiver.example')).toBe(true);
    for (const refused of [
      'http://receiver.example/hooks',
      'https://user:pass@receiver.example/hooks',
      'https://receiver.example/hooks?token=abc',
      'https://receiver.example/hooks#frag',
      'https://receiver.example:8443/hooks',
      'https://receiver.example/ho oks',
      'https://[::1]/hooks',
      `https://receiver.example/${'a'.repeat(2030)}`,
    ]) {
      expect(isEndpointUrl(refused), refused).toBe(false);
    }
  });

  test('labels, display names and external tokens', () => {
    expect(isLabel('scripted-partner')).toBe(true);
    expect(isLabel('Scripted')).toBe(false);
    expect(isLabel('-x')).toBe(false);
    expect(isLabel('a'.repeat(65))).toBe(false);
    expect(isDisplayName('Scripted Test Partner')).toBe(true);
    expect(isDisplayName('   ')).toBe(false);
    expect(isDisplayName('two\nlines')).toBe(false);
    expect(isDisplayName('a'.repeat(201))).toBe(false);
    expect(isExternalToken('ext-123/abc')).toBe(true);
    expect(isExternalToken('a'.repeat(257))).toBe(false);
    expect(isExternalToken('bad\u0085')).toBe(false);
  });
});
