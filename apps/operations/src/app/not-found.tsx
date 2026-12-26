'use client';

import Link from 'next/link';

/** An address that is no page: said plainly, with the way back. It sits inside the access gate. */
export default function NotFound() {
  return (
    <section className="state" data-state="not-found">
      <span className="icon-chip" data-icon="search" aria-hidden="true" />
      <h1>This page could not be found.</h1>
      <p>The address may be old or mistyped. Nothing was changed.</p>
      <p className="way-on">
        <Link href="/ops">Back to the Operations home</Link>
      </p>
    </section>
  );
}
