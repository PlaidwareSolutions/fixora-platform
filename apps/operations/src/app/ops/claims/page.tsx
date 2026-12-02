'use client';

import { ClaimList } from '../../../components/claims/claim-list';
import { ClaimsOnly } from '../../../components/require-permission';

/**
 * `/ops/claims`: the claims in one state and the open form (FIX-OPSW-009). A client component with
 * no data; the claims are read through the API by the component. The page mounts its screen only for
 * a holder of its own key (founder round 32, `ClaimsOnly`).
 */
export default function ClaimsPage() {
  return (
    <ClaimsOnly>
      <ClaimList />
    </ClaimsOnly>
  );
}
