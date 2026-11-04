'use client';

import { OnboardFlow } from '../../../components/onboarding/onboard-flow';
import { Protected } from '../../../components/protected';

/** `/property/onboard`: add your home (FIX-HO-002 D1, D2). */
export default function OnboardPage() {
  return (
    <Protected>
      <OnboardFlow />
    </Protected>
  );
}
