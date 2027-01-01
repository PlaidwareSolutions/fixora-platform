import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

import { OrganizationView } from './organization-view';
import type { OrgView } from '../lib/org-context';

const html = (view: OrgView) =>
  renderToStaticMarkup(<OrganizationView view={view} retry={() => undefined} />);

const READY = {
  phase: 'ready',
  organizationId: '11111111-1111-4111-8111-111111111111',
  name: 'Acme Plumbing LLC',
  role: 'contractor_admin',
} as const;

describe('OrganizationView (AC: a signed-in contractor sees their organization; no membership sees none)', () => {
  it('shows the organization name as the heading, and the role', () => {
    const markup = html(READY);
    expect(markup).toContain('<h1 data-testid="organization-name">Acme Plumbing LLC</h1>');
    expect(markup).toContain('Administrator');
    expect(markup).not.toContain('technician app');
  });

  it('points a technician to the technician app', () => {
    const markup = html({ ...READY, role: 'technician' });
    expect(markup).toContain('Technician');
    expect(markup).toContain('technician app');
  });

  it('shows the no-organization state, a clear explanation and no contractor data, not an error', () => {
    const markup = html({ phase: 'none' });
    expect(markup).toContain('data-state="no_organization"');
    expect(markup).toContain('You are not part of a company yet');
    expect(markup).not.toContain('role="alert"');
    expect(markup).not.toContain('organization-name');
  });

  it('shows nothing of an organization when it is ambiguous', () => {
    const markup = html({ phase: 'ambiguous' });
    expect(markup).toContain('data-state="ambiguous"');
    expect(markup).toMatch(
      /only one\. <a class="in-text"[^>]*>Contact Fixora support<\/a> for help/,
    );
    expect(markup).not.toContain('organization-name');
  });

  it('shows the shared error with its support reference and a retry for an unavailable server', () => {
    const markup = html({ phase: 'error', state: 'unavailable', reference: 'ref-9' });
    expect(markup).toContain('data-state="unavailable"');
    expect(markup).toContain('ref-9');
    expect(markup).toContain('Try again');
  });

  it('shows loading for the signed-out and loading phases and no organization data', () => {
    for (const phase of ['signed_out', 'loading'] as const) {
      const markup = html({ phase });
      expect(markup).toContain('data-state="loading"');
      expect(markup).not.toContain('organization-name');
    }
  });
});
