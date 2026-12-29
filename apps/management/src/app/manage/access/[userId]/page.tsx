'use client';

import { PageTitle } from '@fixora/staff-shell';
import Link from 'next/link';
import { useParams } from 'next/navigation';

import { UsersOnly } from '../../../../components/require-permission';
import { UserScreen } from '../../../../components/users/user-screen';

/**
 * `/manage/access/{userId}` (FIX-MGMT-012 D-1): one account. A client component with no data; the
 * identifier is read from the path and the screen reads the rest. A path that is not an account
 * identifier reads nothing. The screen is keyed by it, so another account starts a fresh screen.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function idOf(raw: string): string | undefined {
  try {
    const decoded = decodeURIComponent(raw);
    return UUID.test(decoded) ? decoded : undefined;
  } catch {
    return undefined;
  }
}

export default function UserPage() {
  const params = useParams<{ userId: string }>();
  const userId = idOf(params.userId);
  return (
    <UsersOnly>
      {userId === undefined ? (
        <section className="empty">
          <span className="icon-chip" data-icon="search" aria-hidden="true" />
          <PageTitle name="That is not an account link" />
          <h1>That is not an account link</h1>
          <p>The address may be mistyped or cut short.</p>
          <div className="actions">
            <Link className="button" href="/manage/access">
              All accounts
            </Link>
          </div>
        </section>
      ) : (
        <UserScreen key={userId} userId={userId} />
      )}
    </UsersOnly>
  );
}
