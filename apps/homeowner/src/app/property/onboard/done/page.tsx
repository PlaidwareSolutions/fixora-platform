'use client';

import { Suspense } from 'react';

import { DoneFlow } from '../../../../components/onboarding/done-flow';
import { Protected } from '../../../../components/protected';
import { StateView } from '../../../../components/state-view';

/** `/property/onboard/done?property=<uuid>`: the confirmation (FIX-HO-002 D1). */
export default function DonePage() {
  return (
    <Protected>
      <Suspense fallback={<StateView state="loading" />}>
        <DoneFlow />
      </Suspense>
    </Protected>
  );
}
