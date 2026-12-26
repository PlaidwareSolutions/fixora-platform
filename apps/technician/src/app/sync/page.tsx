'use client';

import { PageHead } from '../../components/page-head';
import { Protected } from '../../components/protected';
import { SyncCenterScreen } from '../../components/sync-center';

/** `/sync`: what this device has not had confirmed by Fixora, protected (FIX-TECH-017). */
export default function SyncPage() {
  return (
    <Protected>
      <PageHead title="Sync" lead="What this device still holds and Fixora has not confirmed." />
      <SyncCenterScreen />
    </Protected>
  );
}
