/**
 * `/ops`, the Operations home (Operations App Specification section 5). Reached only through the
 * access gate. FIX-OPSW-001 builds the shell only: no queue, no case, no action. The text is a
 * placeholder marked not for release; later requirements (FIX-OPSW-005) add the queues here.
 *
 * The gate is a client component, so the server still sends a page's own output in the document's
 * script payload to a visitor who is not admitted. A page therefore holds no data and no text that
 * says anything about a person: protected data is read through the API, which authorises it.
 */
export default function OperationsHome() {
  return (
    <>
      <h1>Operations</h1>
      <p>Queues and cases are not available yet. (Placeholder text, not for release.)</p>
    </>
  );
}
