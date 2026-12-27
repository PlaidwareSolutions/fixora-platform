'use client';

import { useRouter } from 'next/navigation';

import { useServices } from '../lib/app-context';
import { ROUTES } from '../lib/routes';

/** Ends the session and returns to the entry screen. One per page: the menu's, or the Account page's. */
export function SignOutButton({ className }: { readonly className?: string }) {
  const { session } = useServices();
  const router = useRouter();
  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        void session.signOut().then(() => {
          router.replace(ROUTES.entry);
        });
      }}
    >
      Sign out
    </button>
  );
}
