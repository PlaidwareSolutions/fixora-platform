'use client';

/**
 * `/ops`, the Operations home (Operations App Specification section 5). Reached only through the
 * access gate. FIX-OPSW-001 builds the shell only: no queue, no case, no action. The text is a
 * placeholder marked not for release; later requirements (FIX-OPSW-005) add the queues here.
 *
 * Every page is a client component with no data (a scan enforces it): the gate is client side, so a
 * server component's output would travel in the document to a visitor who is not admitted. Protected
 * data is read through the API, which authorises it, and never rendered on the server.
 */
export default function OperationsHome() {
  return (
    <>
      <h1>Operations</h1>
      <p>Queues and cases are not available yet. (Placeholder text, not for release.)</p>
    </>
  );
}
