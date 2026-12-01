'use client';

import { PoliciesScreen } from '../../../components/policies/policies-screen';
import { PoliciesOnly } from '../../../components/require-permission';

/**
 * `/manage/policies` (FIX-MGMT-004 D-1): reached only through the access gate, and mounted only for a
 * person whose server list holds `policy-version.read`. A client component with no data (the scan).
 */
export default function PoliciesPage() {
  return (
    <PoliciesOnly>
      <PoliciesScreen />
    </PoliciesOnly>
  );
}
