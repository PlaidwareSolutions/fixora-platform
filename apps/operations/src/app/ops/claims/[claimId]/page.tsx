'use client';

import { useParams } from 'next/navigation';

import { ClaimWorkbench } from '../../../../components/claims/claim-workbench';
import { ClaimsOnly } from '../../../../components/require-permission';

/**
 * `/ops/claims/{claimId}`: one claim's workbench (FIX-OPSW-009). A client component with no data; the
 * claim is read through the API by the component. The page mounts its screen only for a holder of its
 * own key (founder round 32, `ClaimsOnly`).
 */
export default function ClaimWorkbenchPage() {
  const params = useParams<{ claimId: string }>();
  return (
    <ClaimsOnly>
      <ClaimWorkbench claimId={params.claimId} />
    </ClaimsOnly>
  );
}
