'use client';

import { PendingFlow } from '../../../components/account/pending-flow';
import { Protected } from '../../../components/protected';

/** `/account/pending`: an account whose email is not verified yet (OD-ID-002-02); no household creation. */
export default function AccountPendingPage() {
  return (
    <Protected>
      <PendingFlow />
    </Protected>
  );
}
