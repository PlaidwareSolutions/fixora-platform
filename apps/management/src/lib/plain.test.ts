import { describe, expect, it } from 'vitest';

import { plainAction, plainEvent, plainName, plainParts } from './plain';

describe('the plain reading of a key', () => {
  it('uses the words of the key, in its order, and adds none', () => {
    expect(plainName('platform_admin')).toBe('Platform admin');
    expect(plainName('LEAK_REPAIR')).toBe('Leak repair');
    expect(plainName('vetoWindowHours')).toBe('Veto window hours');
    expect(plainName('ai-rollout.read')).toBe('AI rollout read');
    expect(plainName('')).toBe('');
    expect(plainName('--')).toBe('--');
  });

  it('reads a dotted key as its area and its name', () => {
    expect(plainParts('fulfillment.booking-blocks')).toEqual({
      area: 'Fulfillment',
      name: 'Booking blocks',
    });
    expect(plainParts('supply.onboarding.identity.staff-attestation')).toEqual({
      area: 'Supply',
      name: 'Onboarding identity staff attestation',
    });
    expect(plainParts('one')).toEqual({ area: '', name: 'One' });
    expect(plainParts('.odd')).toEqual({ area: '', name: 'Odd' });
  });

  it('reads an audit action as its record and what was done to it', () => {
    expect(plainAction('identity.user.suspend')).toBe('User suspend');
    expect(plainAction('audit-event.reveal')).toBe('Audit event reveal');
    expect(plainAction('sign-in')).toBe('Sign in');
  });

  it('reads an event name without the product prefix', () => {
    expect(plainEvent('fixora.diagnosis_ai.safety_escalated')).toBe('Safety escalated');
  });
});
