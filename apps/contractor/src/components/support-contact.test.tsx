import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { LoadState } from '../lib/use-server';
import type { SupportContactResponse } from '@fixora/api-client';

import { SupportContactCard } from './support-contact';

const EXAMPLE = {
  phone: '+15125550142',
  email: 'support@fixora.example',
  hours: 'Monday to Friday, 8 am to 6 pm',
  placeholder: true,
};
const card = (result: LoadState<SupportContactResponse>) =>
  renderToStaticMarkup(<SupportContactCard result={result} retry={() => undefined} />);
const shown = (support_contact: SupportContactResponse['support_contact']) =>
  card({ phase: 'success', data: { support_contact } });

describe('the contact on the support page (FIX-MGMT-008 Part 2)', () => {
  it('an example is marked, says the line is not open, and cannot be rung or written to', () => {
    const html = shown(EXAMPLE);
    expect(html).toContain('(512) 555-0142');
    expect(html).toMatch(/not open yet\. <small[^>]*>\(Placeholder\)<\/small>/);
    expect(html).not.toMatch(/tel:|mailto:/);
  });

  it('a real contact has its links and no mark', () => {
    const html = shown({
      ...EXAMPLE,
      phone: '+19992345678',
      email: 'help@fixora.zz',
      placeholder: false,
    });
    expect(html).toContain('<a href="tel:+19992345678">(999) 234-5678</a>');
    expect(html).toContain('<a href="mailto:help@fixora.zz">help@fixora.zz</a>');
    expect(html).not.toContain('(Placeholder)');
  });

  it('with no contact, a bad one or a failed read there is no number and no address', () => {
    const none = shown(null);
    const bad = shown({ ...EXAMPLE, phone: 'javascript:alert(1)' });
    const failed = card({
      phase: 'error',
      state: 'unexpected',
      failure: { kind: 'network', correlationId: 'x' } as never,
    });
    for (const html of [none, bad]) expect(html).toContain('The support line is not open yet.');
    expect(failed).toContain('so none are shown');
    expect(failed).toContain('Try again');
    for (const html of [none, bad, failed]) expect(html).not.toMatch(/555|@|href|javascript/);
  });
});
