'use client';

import { useEffect } from 'react';

import { OrganizationView } from '../../components/organization-view';
import { Protected } from '../../components/protected';
import { useServices } from '../../lib/app-context';
import { useOrganization } from '../../lib/organization';

/** The one screen of this requirement: who the person is, and which organization they act for. */
function Dashboard() {
  const { view, retry } = useOrganization();
  const { reporter } = useServices();
  const phase = view.phase;
  useEffect(() => {
    if (phase === 'ready') {
      reporter.report({ kind: 'funnel', name: 'organization_context_viewed', route: '/dashboard' });
    } else if (phase === 'none') {
      reporter.report({ kind: 'funnel', name: 'no_organization_viewed', route: '/dashboard' });
    }
  }, [phase, reporter]);
  return <OrganizationView view={view} retry={retry} />;
}

/** `/dashboard`: the authenticated landing in the organization's context. */
export default function DashboardPage() {
  return (
    <Protected>
      <Dashboard />
    </Protected>
  );
}
