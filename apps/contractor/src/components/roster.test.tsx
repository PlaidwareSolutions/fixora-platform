import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { CredentialList, EligibilityBlock, RosterList, TechnicianProblem } from './roster';

const T = {
  id: '0a1b2c3d-1111-4111-8111-111111111111',
  contractor_id: '22222222-2222-4222-8222-222222222222',
  status: 'DOCUMENTS_PENDING',
  created_at: '2026-10-28T18:00:00.000Z',
  profile_started_at: '2026-10-30T18:00:00.000Z',
  status_changed_at: '2026-11-01T18:00:00.000Z',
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
    // two people who started on one day are told apart by the code
    expect(markup).toContain('Profile started Oct 30, 2026 <span class="ref">0a1b2c3d</span>');
    expect(markup).toContain('Profile started Oct 30, 2026 <span class="ref">9f8e7d6c</span>');
    expect(markup).toContain('data-status="DOCUMENTS_PENDING"');
    expect(markup).toContain('Documents pending');
    expect(markup).toContain('Active');
    expect(markup).toContain('This status since Nov 1, 2026');
    expect(markup.match(/data-testid="roster-row"/g)).toHaveLength(2);
  });

  it('says the day of an invitation only of a place, never of a person', () => {
    const list = (technician: object) =>
      renderToStaticMarkup(<RosterList technicians={[{ ...T, ...technician }]} />);
    // the person who starts first takes the oldest place: its day is not the day they were invited
    expect(list({})).not.toContain('Oct 28');
    const open = list({ status: 'INVITED', profile_started_at: null });
    expect(open).toContain('Open place, made Oct 28, 2026 <span class="ref">0a1b2c3d</span>');
    expect(list({ status: 'INACTIVE', profile_started_at: null })).toContain(
      'Unused place, made Oct 28, 2026',
    );
    // a record in use without a start is not an unused place
    expect(list({ status: 'ACTIVE', profile_started_at: null })).toContain(
      '>Technician <span class="ref">0a1b2c3d</span>',
    );
    // an answer from before the days
    const older = list({ created_at: undefined, profile_started_at: undefined });
    expect(older).toContain('>Technician <span class="ref">0a1b2c3d</span>');
  });

  it('shows an unknown future status as unknown, never raw', () => {
    const markup = renderToStaticMarkup(
      <RosterList technicians={[{ ...T, status: 'NEW_VALUE' as never }]} />,
    );
    expect(markup).toContain('Unknown status');
    expect(markup).not.toMatch(/>NEW_VALUE</);
  });

  it('renders eligibility exactly as reported, with each reason in words', () => {
    const markup = renderToStaticMarkup(
      <EligibilityBlock
        eligibility={{
          technician_id: T.id,
          eligible: false,
          reason_codes: ['NO_ACTIVE_POLICY', 'TECHNICIAN_NOT_ACTIVE'],
          policy_name: 'fixture.internal_policy',
          policy_version: 7,
        }}
      />,
    );
    expect(markup).toContain('data-eligible="false"');
    expect(markup).toContain('Cannot take jobs');
    expect(markup).toContain('<li data-code="NO_ACTIVE_POLICY">No active policy</li>');
    expect(markup).toContain('Their profile is not active.');
    // the name and version of the rule set are internal
    expect(markup).not.toMatch(/policy_|internal policy|version 7/i);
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
    expect(markup).toContain('License');
    expect(markup).toContain('Verified');
    expect(markup).toContain('expires Jan 2, 2027');
    expect(renderToStaticMarkup(<CredentialList credentials={[]} />)).toContain(
      'No credentials yet.',
    );
  });
});

describe('a technician page that does not open', () => {
  const problem = (state: 'validation' | 'not_found' | 'forbidden' | 'unavailable') =>
    renderToStaticMarkup(
      <TechnicianProblem state={state} reference="ref-1" onRetry={() => undefined} />,
    );

  it('a broken link says the technician was not found, with the way back to the list', () => {
    for (const state of ['validation', 'not_found'] as const) {
      const markup = problem(state);
      expect(markup).toContain('data-state="not_found"');
      expect(markup).toContain('<h1>Technician not found</h1>');
      expect(markup).toContain('href="/technicians"');
      expect(markup).not.toContain('Check what you entered');
      expect(markup).not.toContain('Try again');
    }
  });

  it('a refusal and an outage keep their own words', () => {
    expect(problem('forbidden')).toContain('You do not have access');
    expect(problem('forbidden')).not.toContain('not found');
    expect(problem('unavailable')).toContain('Try again');
  });
});
