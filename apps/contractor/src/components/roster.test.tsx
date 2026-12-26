import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { CredentialList, EligibilityBlock, RosterList } from './roster';

const T = {
  id: '0a1b2c3d-1111-4111-8111-111111111111',
  contractor_id: '22222222-2222-4222-8222-222222222222',
  status: 'DOCUMENTS_PENDING',
  status_changed_at: '2026-11-01T10:00:00.000Z',
  version: 3,
  service_profile_approved: false,
} as const;

describe('the roster views (FIX-CON-003)', () => {
  it('lists each technician with the status as the server reports it, linked to its detail', () => {
    const markup = renderToStaticMarkup(
      <RosterList
        technicians={[T, { ...T, id: '9f8e7d6c-1111-4111-8111-111111111111', status: 'ACTIVE' }]}
      />,
    );
    expect(markup).toContain('href="/technicians/0a1b2c3d-1111-4111-8111-111111111111"');
    expect(markup).toContain('Technician 0a1b2c3d');
    expect(markup).toContain('data-status="DOCUMENTS_PENDING"');
    expect(markup).toContain('Documents pending');
    expect(markup).toContain('Active');
    expect(markup).toContain('since Nov 1, 2026');
    expect(markup.match(/data-testid="roster-row"/g)).toHaveLength(2);
  });

  it('shows an unknown future status as unknown, never raw', () => {
    const markup = renderToStaticMarkup(
      <RosterList technicians={[{ ...T, status: 'NEW_VALUE' as never }]} />,
    );
    expect(markup).toContain('Unknown status');
    expect(markup).not.toMatch(/>NEW_VALUE</);
  });

  it('renders eligibility exactly as reported, with the reasons as codes', () => {
    const markup = renderToStaticMarkup(
      <EligibilityBlock
        eligibility={{
          technician_id: T.id,
          eligible: false,
          reason_codes: ['NO_ACTIVE_POLICY'],
          policy_name: null,
          policy_version: null,
        }}
      />,
    );
    expect(markup).toContain('data-eligible="false"');
    expect(markup).toContain('Not eligible');
    expect(markup).toContain('<li data-code="NO_ACTIVE_POLICY">No active policy</li>');
    expect(markup).not.toContain('Checked against');
    // the reasons are in the open, never behind a closed line
    expect(markup).not.toContain('<details');
  });

  it('renders credentials by status and kind only', () => {
    const markup = renderToStaticMarkup(
      <CredentialList
        credentials={[
          {
            id: '33333333-3333-4333-8333-333333333333',
            contractor_id: T.contractor_id,
            technician_id: T.id,
            kind: 'LICENSE',
            credential_code: 'TRADE_LICENSE',
            status: 'VERIFIED',
            expires_at: '2027-01-02T00:00:00.000Z',
            decision_reason_code: null,
            version: 1,
          },
        ]}
      />,
    );
    expect(markup).toContain('Licence');
    expect(markup).toContain('Verified');
    expect(markup).toContain('expires Jan 2, 2027');
    expect(renderToStaticMarkup(<CredentialList credentials={[]} />)).toContain(
      'No credentials recorded.',
    );
  });
});
