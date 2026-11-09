'use client';

import { Protected } from '../../components/protected';
import { TechnicianContextScreen } from '../../components/technician-context';

/** `/home`: the technician's own context, protected (signed-out access goes to sign-in). */
export default function HomePage() {
  return (
    <Protected>
      <h1>Your technician profile</h1>
      <TechnicianContextScreen />
    </Protected>
  );
}
