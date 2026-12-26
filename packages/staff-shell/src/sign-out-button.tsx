'use client';

import { useServices } from './services.js';

/** Ends the session at the provider and drops this tab's copies (FIX-OPSW-001 review M1). */
export function SignOutButton({ className }: { readonly className?: string }) {
  const { session } = useServices();
  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        void session.signOut();
      }}
    >
      Sign out
    </button>
  );
}
