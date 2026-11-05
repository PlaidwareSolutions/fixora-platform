/**
 * `/ops`, the Operations home (Operations App Specification section 5). Reached only through the
 * access gate. FIX-OPSW-001 builds the shell only: no queue, no case, no action. The text is a
 * placeholder marked not for release; later requirements (FIX-OPSW-005) add the queues here.
 */
export default function OperationsHome() {
  return (
    <>
      <h1>Operations</h1>
      <p>
        You are signed in. Queues and cases are not available yet. (Placeholder text, not for
        release.)
      </p>
    </>
  );
}
