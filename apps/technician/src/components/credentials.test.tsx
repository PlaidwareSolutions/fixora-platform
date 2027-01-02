import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { CredentialStatusView } from '../lib/credentials';
import { CredentialAlerts, CredentialList, EligibilityAnswer } from './credentials';

const TECH = 'abcdef12-3333-4333-8333-333333333333';
const credential = (status: string, id = `c-${status}`) => ({
  id,
  kind: 'LICENSE',
  code: 'FIXTURE_CODE',
  status,
  expiresAt: '2030-01-05T00:00:00Z',
  reasonCode: null,
});
const view = (over: Partial<CredentialStatusView> = {}): CredentialStatusView => ({
  technicianId: TECH,
  technicianStatus: 'ACTIVE',
  credentials: [credential('VERIFIED')],
  eligible: true,
  reasons: [],
  ...over,
});
const alerts = (v: CredentialStatusView) =>
  renderToStaticMarkup(<CredentialAlerts view={v} headingId="h" />);
const answer = (v: CredentialStatusView) => renderToStaticMarkup(<EligibilityAnswer view={v} />);
const list = (v: CredentialStatusView) =>
  renderToStaticMarkup(<CredentialList view={v} headingId="l" />);

describe('while the answer is read again', () => {
  const checking = (v: CredentialStatusView) =>
    renderToStaticMarkup(<EligibilityAnswer view={v} checking />);
  it('does not repeat a "Yes", and marks a "No" as being checked', () => {
    expect(checking(view())).toContain('Checking...');
    expect(checking(view())).not.toContain('Yes');
    const no = checking(view({ eligible: false, reasons: ['ELIGIBILITY_BLOCKED'] }));
    expect(no).toContain('No, Fixora says not now.');
    expect(no).toContain('Checking...');
  });
});

describe('the alerts (FIX-TECH-014 AC-1, D-4, D-9)', () => {
  it('nothing at all when the server states none: no heading, no empty list, no "all clear"', () => {
    expect(alerts(view())).toBe('');
  });

  it('a labelled list under "Needs your attention", one item per alert, never role=alert', () => {
    const out = alerts(
      view({
        technicianStatus: 'SUSPENDED',
        eligible: false,
        reasons: ['TECHNICIAN_NOT_ACTIVE', 'ELIGIBILITY_BLOCKED'],
        credentials: [credential('EXPIRED', 'x')],
      }),
    );
    expect(out).toContain('aria-labelledby="h"');
    expect(out).toContain('<h3 id="h">Needs your attention</h3>');
    expect(out.match(/data-testid="credential-alert"/g)).toHaveLength(3);
    expect(out).toContain('data-alert="suspended"');
    expect(out).toContain('data-alert="blocked"');
    expect(out).toContain('data-alert="expired"');
    expect(out).toContain('Your profile is suspended');
    expect(out).toContain('Fixora has placed a block on your profile');
    expect(out).toContain('Your licence <strong>Fixture code</strong> has');
    expect(out).not.toContain('role="alert"');
  });

  it('AC-2: an EXPIRING credential raises no alert and its row reads "Verified" with no status code', () => {
    const v = view({ credentials: [credential('EXPIRING')] });
    expect(alerts(v)).toBe('');
    const row = list(v);
    expect(row).toContain('>Verified<');
    expect(row).not.toContain('EXPIRING');
    expect(row).not.toMatch(/soon|days|expiring/i);
  });
});

describe('the eligibility answer (D-6)', () => {
  it('Yes only when the server says eligible', () => {
    const out = answer(view());
    expect(out).toContain('data-eligible="true"');
    expect(out).toContain('data-yes="true"');
    expect(out).toContain('Yes, Fixora says you can.');
    expect(out).not.toContain('eligibility-reasons');
  });

  it('No with every reason in the server order; an unknown one is kept', () => {
    const out = answer(
      view({ eligible: false, reasons: ['CREDENTIAL_NOT_CURRENT', 'SOMETHING_NEW'] }),
    );
    expect(out).toContain('data-eligible="false"');
    expect(out).toContain('data-yes="false"');
    expect(out).toContain('No, Fixora says not now.');
    expect(out).toContain('aria-label="Why not"');
    expect(out.indexOf('data-reason="CREDENTIAL_NOT_CURRENT"')).toBeLessThan(
      out.indexOf('data-reason="SOMETHING_NEW"'),
    );
    expect(out).toContain('A reason this app does not recognise.');
    // review m2: the unknown code is shown beside the sentence; a known one shows no code
    expect(out).toContain('<code data-testid="eligibility-reason-code">SOMETHING_NEW</code>');
    expect(out.match(/eligibility-reason-code/g)).toHaveLength(1);
  });

  it('review m3: eligible false with no reason never says Yes', () => {
    const out = answer(view({ eligible: false, reasons: [] }));
    expect(out).toContain('data-eligible="false"');
    expect(out).toContain('No, Fixora says not now.');
    expect(out).not.toContain('Yes');
  });
});

describe('the credential list', () => {
  it('each credential with its kind, code, status words and the expiry as its day, the same in every zone; no document', () => {
    const out = list(
      view({
        credentials: [
          credential('VERIFIED', 'a'),
          { ...credential('REJECTED', 'b'), expiresAt: null },
        ],
      }),
    );
    expect(out.match(/data-testid="credential-row"/g)).toHaveLength(2);
    expect(out).toContain('Licence');
    expect(out).toContain('>Not accepted<');
    expect(out).toContain('expiry date Jan 5, 2030<');
    expect(out.match(/credential-expiry/g)).toHaveLength(1);
    expect(out).not.toMatch(/href|<a |<img/);
  });

  it('an empty list says so', () => {
    expect(list(view({ credentials: [] }))).toContain('Fixora holds no credential of yours.');
  });
});
