'use client';

import Link from 'next/link';

/**
 * `/ops`, the Operations home (Operations App Specification section 5). Reached only through the
 * access gate. It links the queues that exist (FIX-OPSW-005, FIX-OPSW-007, FIX-OPSW-006); the other queues are
 * later requirements. The text is a placeholder marked not for release.
 *
 * Every page is a client component with no data (a scan enforces it): the gate is client side, so a
 * server component's output would travel in the document to a visitor who is not admitted. Protected
 * data is read through the API, which authorises it, and never rendered on the server.
 */
export default function OperationsHome() {
  return (
    <>
      <h1>Operations</h1>
      <p>
        <Link href="/ops/ai-review">AI review queue</Link>
      </p>
      <p>
        <Link href="/ops/credentials">Credential review queue</Link>
      </p>
      <p>
        <Link href="/ops/dispatch">Dispatch exceptions</Link>
      </p>
      <p>Other queues and cases are not available yet. (Placeholder text, not for release.)</p>
    </>
  );
}
