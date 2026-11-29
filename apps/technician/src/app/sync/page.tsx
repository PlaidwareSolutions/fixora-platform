'use client';

import { Protected } from '../../components/protected';
import { SyncCenterScreen } from '../../components/sync-center';

/** `/sync`: what this device has not had confirmed by Fixora, protected (FIX-TECH-017). */
export default function SyncPage() {
  return (
    <Protected>
      <h1>Sync</h1>
      <SyncCenterScreen />
    </Protected>
  );
}
