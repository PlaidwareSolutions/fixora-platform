'use client';

import { Suspense } from 'react';

import { OnboardFlow } from '../../../components/onboarding/onboard-flow';
import { Protected } from '../../../components/protected';
import { StateView } from '../../../components/state-view';

/** `/property/onboard`: add your home (FIX-HO-002 D1, D2). */
export default function OnboardPage() {
  return (
    <Protected>
      <Suspense fallback={<StateView state="loading" />}>
        <OnboardFlow />
      </Suspense>
    </Protected>
  );
}
