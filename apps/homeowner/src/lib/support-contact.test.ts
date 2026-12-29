import type { SupportContactResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { supportContactView } from './support-contact';

const REAL = {
  phone: '+19992345678',
  email: 'help@fixora.zz',
  hours: 'Every day, 7 am to 9 pm',
  placeholder: false,
};
const view = (change: object = {}) =>
  supportContactView({ support_contact: { ...REAL, ...change } });

describe('the support contact on the support page', () => {
  it('a real contact can be rung and written to', () => {
    expect(view()).toEqual({
      phone: { text: '(999) 234-5678', href: 'tel:+19992345678' },
      email: { text: 'help@fixora.zz', href: 'mailto:help@fixora.zz' },
      hours: 'Every day, 7 am to 9 pm',
      example: false,
    });
  });

  it('an example has no links, and neither has one without its mark', () => {
    for (const placeholder of [true, undefined]) {
      const shown = view({ placeholder });
      expect(shown?.example).toBe(true);
      expect(JSON.stringify(shown)).not.toMatch(/tel:|mailto:/);
    }
  });

  it('no contact, or one no safe link can be built from, is no contact', () => {
    expect(supportContactView(undefined)).toBeUndefined();
    expect(supportContactView({ support_contact: null })).toBeUndefined();
    for (const change of [
      { phone: '911' },
      { phone: '+19992345678;ext=1' },
      { phone: '+19992345678\n' },
      { email: 'help@fixora.zz?bcc=x@y.net' },
      { email: 'javascript:alert(1)' },
      { email: '' },
    ]) {
      expect(view(change), JSON.stringify(change)).toBeUndefined();
    }
  });
});
