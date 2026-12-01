'use client';

import { useParams } from 'next/navigation';

import { PolicyScreen } from '../../../../components/policies/policy-screen';
import { PoliciesOnly } from '../../../../components/require-permission';

/**
 * `/manage/policies/{policyName}` (FIX-MGMT-004 D-1): one policy's versions and the draft form. A
 * client component with no data; the name is read from the path and the screen reads the rest. The
 * screen is keyed by the name, so another policy starts a fresh screen.
 */
export default function PolicyPage() {
  const params = useParams<{ policyName: string }>();
  const policyName = decodeURIComponent(params.policyName);
  return (
    <PoliciesOnly>
      <PolicyScreen key={policyName} policyName={policyName} />
    </PoliciesOnly>
  );
}
