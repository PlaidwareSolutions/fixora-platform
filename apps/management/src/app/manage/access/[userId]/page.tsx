'use client';

import { useParams } from 'next/navigation';

import { UsersOnly } from '../../../../components/require-permission';
import { UserScreen } from '../../../../components/users/user-screen';

/**
 * `/manage/access/{userId}` (FIX-MGMT-012 D-1): one account. A client component with no data; the
 * identifier is read from the path and the screen reads the rest. The screen is keyed by it, so
 * another account starts a fresh screen.
 */
export default function UserPage() {
  const params = useParams<{ userId: string }>();
  const userId = decodeURIComponent(params.userId);
  return (
    <UsersOnly>
      <UserScreen key={userId} userId={userId} />
    </UsersOnly>
  );
}
