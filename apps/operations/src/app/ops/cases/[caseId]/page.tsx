'use client';

import { useParams } from 'next/navigation';

import { CaseWorkspace } from '../../../../components/cases/case-workspace';
import { CasesOnly } from '../../../../components/require-permission';

/**
 * `/ops/cases/{caseId}`: one Operations case's workspace (FIX-OPSW-010 D-1). A client component with
 * no data; the case is read through the API by the component. The page mounts its screen only for a
 * holder of `ops-case.read` (`CasesOnly`).
 */
export default function OpsCasePage() {
  const params = useParams<{ caseId: string }>();
  // another case is another workspace: nothing answered, refused or confirmed carries over
  return (
    <CasesOnly>
      <CaseWorkspace key={params.caseId} caseId={params.caseId} />
    </CasesOnly>
  );
}
