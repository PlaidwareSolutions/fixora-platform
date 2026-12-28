'use client';

import { NotificationsScreen } from '../../components/notifications';
import { PageHead } from '../../components/page-head';
import { Protected } from '../../components/protected';

/** `/notifications`: the person's own notices from Fixora, protected. */
export default function NotificationsPage() {
  return (
    <Protected>
      <PageHead title="Notifications" lead="What Fixora sent you in this app, newest first." />
      <NotificationsScreen />
    </Protected>
  );
}
