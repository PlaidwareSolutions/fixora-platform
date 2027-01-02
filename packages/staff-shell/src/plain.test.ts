import { describe, expect, it } from 'vitest';

import { plainAction, plainName } from './plain.js';

describe('the plain reading of a key', () => {
  it('uses the words of the key, in its order, and adds none', () => {
    expect(plainName('platform_admin')).toBe('Platform admin');
    expect(plainName('LEAK_REPAIR')).toBe('Leak repair');
    expect(plainName('vetoWindowHours')).toBe('Veto window hours');
    expect(plainName('ai-rollout.read')).toBe('AI rollout read');
    expect(plainName('')).toBe('');
    expect(plainName('--')).toBe('--');
  });

  it('reads an audit action as its record and what was done to it', () => {
    expect(plainAction('identity.user.suspend')).toBe('User suspend');
    expect(plainAction('audit-event.reveal')).toBe('Audit event reveal');
    expect(plainAction('sign-in')).toBe('Sign in');
  });
});
