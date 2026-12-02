'use client';

import { IncidentList } from '../../../components/incidents/incident-list';
import { IncidentsOnly } from '../../../components/require-permission';

/**
 * `/ops/incidents`: the incidents of one work order and the open form (FIX-OPSW-009 Part 2). A client
 * component with no data; the incidents are read through the API by the component. The page mounts
 * its screen only for a holder of its own key (`IncidentsOnly`).
 */
export default function IncidentsPage() {
  return (
    <IncidentsOnly>
      <IncidentList />
    </IncidentsOnly>
  );
}
