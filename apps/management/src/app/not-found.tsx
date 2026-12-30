'use client';

import { PageTitle } from '@fixora/staff-shell';
import Link from 'next/link';

/** A path that is no page of this application (inside the shell, once the person is admitted). */
export default function NotFoundPage() {
  return (
    <section className="empty" data-state="not-found">
      <span className="icon-chip" data-icon="search" aria-hidden="true" />
      <PageTitle name="There is no such page" />
      <h1>There is no such page</h1>
      <p>The address may be mistyped, or the page may have moved.</p>
      <div className="actions">
        <Link className="button" href="/manage">
          Back to Management home
        </Link>
      </div>
    </section>
  );
}
