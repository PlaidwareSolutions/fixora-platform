'use client';

import { useParams } from 'next/navigation';

import { IncidentView } from '../../../../components/incidents/incident-view';
import { IncidentsOnly } from '../../../../components/require-permission';

/**
 * `/ops/incidents/{incidentId}`: one incident (FIX-OPSW-009 Part 2). A client component with no data;
 * the incident is read through the API by the component. The page mounts its screen only for a holder
 * of its own key (`IncidentsOnly`).
 */
export default function IncidentPage() {
  const params = useParams<{ incidentId: string }>();
  return (
    <IncidentsOnly>
      <IncidentView incidentId={params.incidentId} />
    </IncidentsOnly>
  );
}
