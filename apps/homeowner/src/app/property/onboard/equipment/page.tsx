'use client';

import { Suspense } from 'react';

import { EquipmentFlow } from '../../../../components/onboarding/equipment-flow';
import { Protected } from '../../../../components/protected';
import { StateView } from '../../../../components/state-view';

/** `/property/onboard/equipment?property=<uuid>`: the optional equipment step (FIX-HO-002 D1, D5). */
export default function EquipmentPage() {
  return (
    <Protected>
      <Suspense fallback={<StateView state="loading" />}>
        <EquipmentFlow />
      </Suspense>
    </Protected>
  );
}
