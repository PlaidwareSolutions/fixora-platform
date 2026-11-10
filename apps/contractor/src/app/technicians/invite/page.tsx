'use client';

import { InviteScreen } from '../../../components/invite-technician';
import { Protected } from '../../../components/protected';

/** `/technicians/invite`: invite a technician with a one-time link (FIX-CON-004). */
export default function InvitePage() {
  return (
    <Protected>
      <InviteScreen />
    </Protected>
  );
}
