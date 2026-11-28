'use client';

import { CredentialsScreen } from '../../components/credentials';
import { Protected } from '../../components/protected';

/** `/credentials`: my credential status and eligibility, protected (FIX-TECH-014). */
export default function CredentialsPage() {
  return (
    <Protected>
      <h1>Credentials</h1>
      <CredentialsScreen />
    </Protected>
  );
}
