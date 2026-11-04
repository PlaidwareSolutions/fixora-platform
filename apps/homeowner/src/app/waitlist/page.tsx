'use client';

import { Protected } from '../../components/protected';
import { WaitlistFlow } from '../../components/onboarding/waitlist-flow';

/** `/waitlist`: my entries, leave, withdraw consent (FIX-HO-002 D1, D7). */
export default function WaitlistPage() {
  return (
    <Protected>
      <WaitlistFlow />
    </Protected>
  );
}
