'use client';

import { MembersScreen } from '../../../components/members';
import { Protected } from '../../../components/protected';

/** `/technicians/members`: the company's members and their removal (FIX-CON-004). */
export default function MembersPage() {
  return (
    <Protected>
      <MembersScreen />
    </Protected>
  );
}
