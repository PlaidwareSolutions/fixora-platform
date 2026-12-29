'use client';

import { useEffect } from 'react';

import { OrganizationView } from '../../components/organization-view';
import { Protected } from '../../components/protected';
import { ToDoList } from '../../components/to-do';
import { useServices } from '../../lib/app-context';
import { offersSection } from '../../lib/org-context';
import { useOrganization } from '../../lib/organization';
import { ROUTES } from '../../lib/routes';

/** The one screen of this requirement: who the person is, and which organization they act for. */
function Dashboard() {
  const { view, retry } = useOrganization();
  const { reporter, settings } = useServices();
  const phase = view.phase;
  useEffect(() => {
    if (phase === 'ready') {
      reporter.report({ kind: 'funnel', name: 'organization_context_viewed', route: '/dashboard' });
    } else if (phase === 'none') {
      reporter.report({ kind: 'funnel', name: 'no_organization_viewed', route: '/dashboard' });
    }
  }, [phase, reporter]);
  return (
    <OrganizationView view={view} retry={retry}>
      {/* the list reads what the administrators' pages read, so only a role offered them mounts it */}
      {view.phase === 'ready' && offersSection(view.role, ROUTES.profile) ? (
        <ToDoList key={view.organizationId} contractorId={view.organizationId} />
      ) : null}
      {view.phase === 'ready' &&
      view.role === 'technician' &&
      settings.technicianAppOrigin !== undefined ? (
        <p>
          <a href={settings.technicianAppOrigin} className="action-link">
            Open the technician app
          </a>
        </p>
      ) : null}
    </OrganizationView>
  );
}

/** `/dashboard`: the authenticated landing in the organization's context. */
export default function DashboardPage() {
  return (
    <Protected>
      <Dashboard />
    </Protected>
  );
}
