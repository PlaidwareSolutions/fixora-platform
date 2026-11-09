'use client';

import { StateView } from './state-view';
import { ROLE_LABEL, type OrgView } from '../lib/org-context';

/** What the dashboard shows for each organization view (FIX-CON-001 D-4, D-9). Presentation only. */
export function OrganizationView({
  view,
  retry,
}: {
  readonly view: OrgView;
  readonly retry: () => void;
}) {
  switch (view.phase) {
    case 'signed_out':
    case 'loading':
      return <StateView state="loading" />;
    case 'error':
      return (
        <StateView
          state={view.state}
          {...(view.reference === undefined ? {} : { reference: view.reference })}
          onRetry={retry}
        />
      );
    case 'none':
      return (
        <section aria-labelledby="no-org-heading" className="state" data-state="no_organization">
          <h1 id="no-org-heading">No organization yet</h1>
          <p>
            Your account is not part of a service company on Fixora, so there is nothing to show
            here. If you expected to see a company, ask your company administrator to invite you, or
            contact Fixora support.
          </p>
        </section>
      );
    case 'ambiguous':
      return (
        <section aria-labelledby="ambiguous-heading" className="state" data-state="ambiguous">
          <h1 id="ambiguous-heading">We could not choose your organization</h1>
          <p>
            Your account appears to belong to more than one service company, which this app does not
            support yet. Nothing is shown. Contact Fixora support.
          </p>
        </section>
      );
    case 'ready':
      return (
        <>
          <h1 data-testid="organization-name">{view.name}</h1>
          <p>
            Your role: <span data-testid="organization-role">{ROLE_LABEL[view.role]}</span>
          </p>
          {view.role === 'technician' ? (
            <p>
              Technician work is in the Fixora technician app. This app is for managing the company.
            </p>
          ) : null}
        </>
      );
  }
}
