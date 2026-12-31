'use client';

import { NotificationsScreen } from '../../components/notifications';
import { Protected } from '../../components/protected';

/** `/notifications`: what Fixora told the signed-in administrator in the app (FIX-CON-013 step d). */
export default function NotificationsPage() {
  return (
    <Protected>
      <NotificationsScreen />
    </Protected>
  );
}
