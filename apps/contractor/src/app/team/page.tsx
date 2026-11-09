'use client';

import { Protected } from '../../components/protected';
import { TeamScreen } from '../../components/team';

/** `/team`: the company's people and their roles (FIX-CON-011). */
export default function TeamPage() {
  return (
    <Protected>
      <TeamScreen />
    </Protected>
  );
}
