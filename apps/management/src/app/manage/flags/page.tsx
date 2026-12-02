'use client';

import { FlagsScreen } from '../../../components/flags/flags-screen';
import { FlagsOnly } from '../../../components/require-permission';

/**
 * `/manage/flags` (FIX-MGMT-006 D-1; the API is `/api/v1/manage/feature-flags`, FIX-PLAT-007 F-10):
 * reached only through the access gate, and mounted only for a person whose server list holds
 * `feature-flag.read`. A client component with no data (the scan).
 */
export default function FlagsPage() {
  return (
    <FlagsOnly>
      <FlagsScreen />
    </FlagsOnly>
  );
}
