'use client';

import { useServices } from '../lib/app-context';

/** Ends the session at the provider and drops this tab's copies (FIX-OPSW-001 review M1). */
export function SignOutButton() {
  const { session } = useServices();
  return (
    <button
      type="button"
      onClick={() => {
        void session.signOut();
      }}
    >
      Sign out
    </button>
  );
}
