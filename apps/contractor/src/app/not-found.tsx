import Link from 'next/link';

import { ROUTES } from '../lib/routes';

/** An address this app does not serve: static text and the way back. */
export default function NotFoundPage() {
  return (
    <section className="empty" data-state="not_found">
      <span className="icon-chip" data-icon="search" aria-hidden="true" />
      <h1>We could not find that page</h1>
      <p>The address may be mistyped, or the page may have moved.</p>
      <p>
        <Link href={ROUTES.dashboard}>Go to the dashboard</Link>
      </p>
    </section>
  );
}
