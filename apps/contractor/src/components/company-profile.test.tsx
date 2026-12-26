import type { ContractorAgreementResponse } from '@fixora/api-client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { AgreementPanel, ProfileForm } from './company-profile';

const CONTRACTOR = '11111111-1111-4111-8111-111111111111';
const agreement = (
  overrides: Partial<ContractorAgreementResponse> = {},
): ContractorAgreementResponse => ({
  contractor_id: CONTRACTOR,
  status: 'NOT_AVAILABLE',
  active_version_label: null,
  acceptance: null,
  ...overrides,
});
const panel = (value: ContractorAgreementResponse) =>
  renderToStaticMarkup(
    <AgreementPanel agreement={value} pending={false} onAccept={() => undefined} />,
  );

describe('the agreement panel (FIX-CON-002 D-5: fail closed)', () => {
  it('says the agreement is not available and offers nothing to accept', () => {
    const markup = panel(agreement());
    expect(markup).toContain('data-status="NOT_AVAILABLE"');
    expect(markup).toContain('The agreement is not available yet');
    expect(markup).not.toContain('<button');
    expect(markup).not.toContain('agreement-version');
  });

  it('offers the acceptance only for a pending version, named by its label', () => {
    const markup = panel(agreement({ status: 'PENDING', active_version_label: 'FIXTURE-V1' }));
    expect(markup).toContain('data-testid="agreement-version">FIXTURE-V1<');
    expect(markup).toContain('Accept version FIXTURE-V1');
  });

  it('shows an accepted version with its date and no button', () => {
    const markup = panel(
      agreement({
        status: 'ACCEPTED',
        active_version_label: 'FIXTURE-V1',
        acceptance: { version_label: 'FIXTURE-V1', accepted_at: '2026-11-09T12:00:00.000Z' },
      }),
    );
    expect(markup).toContain('Agreement accepted');
    expect(markup).toContain(
      'Accepted version <code>FIXTURE-V1</code> on Nov 9, 2026, 12:00 PM UTC.',
    );
    expect(markup).not.toContain('<button');
  });

  it('keeps an earlier acceptance as history when a newer version is pending', () => {
    const markup = panel(
      agreement({
        status: 'PENDING',
        active_version_label: 'FIXTURE-V2',
        acceptance: { version_label: 'FIXTURE-V1', accepted_at: '2026-11-09T12:00:00.000Z' },
      }),
    );
    expect(markup).toContain('Accepted version <code>FIXTURE-V1</code>');
    expect(markup).toContain('Accept version FIXTURE-V2');
  });
});

describe('the profile form', () => {
  const form = (props: Partial<Parameters<typeof ProfileForm>[0]> = {}) =>
    renderToStaticMarkup(
      <ProfileForm
        initialName="Acme Plumbing LLC"
        version={3}
        pending={false}
        saved={false}
        onSubmit={() => undefined}
        {...props}
      />,
    );

  it('starts from the saved name, labelled, with a save button', () => {
    const markup = form();
    expect(markup).toContain('Legal name of the company');
    expect(markup).toContain('value="Acme Plumbing LLC"');
    expect(markup).toContain('Save profile');
    expect(markup).not.toContain('profile-saved');
  });

  it('confirms a save and shows a problem as an alert tied to the field', () => {
    expect(form({ saved: true })).toContain('Profile saved.');
    const problem = form({ problem: 'Check the legal name and try again.' });
    expect(problem).toContain('role="alert"');
    expect(problem).toContain('aria-invalid="true"');
  });

  it('disables saving while a save is in flight', () => {
    expect(form({ pending: true })).toContain('disabled=""');
  });
});
