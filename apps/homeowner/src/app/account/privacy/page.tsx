'use client';

import { PrivacyFlow } from '../../../components/privacy/privacy-flow';
import { Protected } from '../../../components/protected';

/** `/account/privacy` (FIX-ID-006 Part A): consents, closing the account and asking for deletion. */
export default function AccountPrivacyPage() {
  return (
    <Protected>
      <PrivacyFlow />
    </Protected>
  );
}
