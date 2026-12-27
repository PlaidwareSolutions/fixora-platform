import { describe, expect, it } from 'vitest';

import { COMPANY_ID, ITEM_ID } from './fixtures';
import { setupAddressOf } from './setup-address';

/** The setup address is read only from a stored repeat, and only when it is a plain https address (L-6). */
const answer = (url: string | null, result: 'RECORDED' | 'STILL_UNCLEAR' = 'RECORDED') => ({
  payee_organization_id: COMPANY_ID,
  reconciliation_item_id: ITEM_ID,
  result,
  provider_created_at: null,
  onboarding: url === null ? null : { url, valid_until: '2026-12-25T11:00:00.000Z' },
});

describe('the setup address of a company', () => {
  it('is taken as the server sent it, with its company and its end', () => {
    expect(setupAddressOf(answer('https://setup.example.test/s/abc?x=1#y'), true)).toEqual({
      companyId: COMPANY_ID,
      address: 'https://setup.example.test/s/abc?x=1#y',
      validUntil: '2026-12-25T11:00:00.000Z',
    });
  });

  it.each([
    null,
    '',
    'setup.example.test/s/abc',
    'http://setup.example.test/s/abc',
    'javascript:alert(1)',
    'https://user:word@setup.example.test/',
  ])('%s is no address to hand over', (url) => {
    expect(setupAddressOf(answer(url), true)).toBeUndefined();
  });

  it('is not taken from an answer that arrives after the session ended', () => {
    expect(setupAddressOf(answer('https://setup.example.test/s'), false)).toBeUndefined();
  });

  it('is taken from the answer to “Make a new setup address” too, by the same rules (G-COM-002-11 a)', () => {
    const fresh = (url: string) => ({
      payee_organization_id: COMPANY_ID,
      onboarding: { url, valid_until: '2026-12-25T11:00:00.000Z' },
    });
    expect(setupAddressOf(fresh('https://setup.example.test/s'), true)).toEqual({
      companyId: COMPANY_ID,
      address: 'https://setup.example.test/s',
      validUntil: '2026-12-25T11:00:00.000Z',
    });
    expect(setupAddressOf(fresh('http://setup.example.test/s'), true)).toBeUndefined();
    expect(setupAddressOf(fresh('https://setup.example.test/s'), false)).toBeUndefined();
  });

  it('comes with a stored account only', () => {
    expect(
      setupAddressOf(answer('https://setup.example.test/s', 'STILL_UNCLEAR'), true),
    ).toBeUndefined();
  });
});
