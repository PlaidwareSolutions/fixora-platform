'use client';

import { CredentialsScreen } from '../../components/credentials';
import { Protected } from '../../components/protected';

/** `/credentials`: the company's credentials and their documents (FIX-CON-005). */
export default function CredentialsPage() {
  return (
    <Protected>
      <CredentialsScreen />
    </Protected>
  );
}
