'use client';

import { PasskeysFlow } from '../../../components/account/passkeys-flow';
import { Protected } from '../../../components/protected';

/** `/account/passkeys` (FIX-HO-021): list, add and remove passkeys; recent sign-in first. */
export default function AccountPasskeysPage() {
  return (
    <Protected>
      <PasskeysFlow />
    </Protected>
  );
}
