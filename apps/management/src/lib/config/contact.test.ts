import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  type OpenChange,
  nextStepOf,
  phoneText,
  typedEmail,
  typedHours,
  typedPhone,
} from './contact';

const ok = (typed: object) => 'value' in typed;

describe('what a person types for the support contact (FIX-MGMT-008 Part 2)', () => {
  it('takes a phone number however it is written, and shows it the same way', () => {
    for (const typed of [
      '(512) 555-0142',
      '512-555-0142',
      '512.555.0142',
      '5125550142',
      '+1 512 555 0142',
      '1 (512) 555-0142 ',
    ])
      expect(typedPhone(typed), typed).toEqual({ value: '+15125550142' });
    expect(phoneText('+15125550142')).toBe('(512) 555-0142');
  });

  it('refuses what is no number, and one that could be real', () => {
    for (const typed of ['', '555-0142', '911', '512-555-01422', '(112) 555-0142', 'call us'])
      expect(typedPhone(typed), typed).toMatchObject({
        problem: expect.stringContaining('US phone number') as string,
      });
    for (const typed of ['512-555-0200', '999-234-5678'])
      expect(typedPhone(typed), typed).toMatchObject({
        problem: expect.stringContaining('real number') as string,
      });
  });

  it('takes one plain address that no mail can reach', () => {
    expect(typedEmail(' Support@Fixora.example ')).toEqual({ value: 'support@fixora.example' });
    for (const typed of ['', 'support', 'a@b.example?x=1', 'a@b.example, c@d.example'])
      expect(typedEmail(typed), typed).toMatchObject({
        problem: expect.stringContaining('one email address') as string,
      });
    expect(typedEmail('help@fixora.zz')).toMatchObject({
      problem: expect.stringContaining('real address') as string,
    });
  });

  it('takes one short line of hours', () => {
    expect(ok(typedHours('Monday to Friday, 8 am to 6 pm'))).toBe(true);
    for (const typed of ['', '9', 'x'.repeat(81), 'see https://fixora.example', '<b>9 to 5</b>'])
      expect(ok(typedHours(typed)), typed).toBe(false);
  });

  it('what it sends fits the contract', () => {
    const contract = readFileSync(
      join(import.meta.dirname, '..', '..', '..', '..', '..', 'contracts', 'api', 'openapi.yaml'),
      'utf8',
    );
    const schema = contract.slice(contract.indexOf('\n    SupportContact:'));
    const [phone, email] = [...schema.matchAll(/pattern: '(.*)'/g)].map((m) => m[1] ?? '');
    expect('+15125550142').toMatch(new RegExp(phone ?? '$^'));
    expect('support@fixora.example').toMatch(new RegExp(email ?? '$^'));
  });
});

describe('the next step of a new contact', () => {
  const change = (status: OpenChange['status']) => ({ status, drafted_by: 'a' }) as OpenChange;
  it('its author waits for somebody else to approve it', () => {
    expect(nextStepOf(change('DRAFT'), 'a')).toBe('validate');
    expect(nextStepOf(change('VALIDATED'), 'a')).toBe('wait');
    expect(nextStepOf(change('VALIDATED'), 'b')).toBe('approve');
    expect(nextStepOf(change('APPROVED'), 'a')).toBe('activate');
    expect(nextStepOf(change('DECLINED'), 'a')).toBeUndefined();
  });
});
