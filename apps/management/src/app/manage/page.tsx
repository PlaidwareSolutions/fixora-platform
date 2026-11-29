'use client';

/**
 * `/manage`, the Management home (Management App Specification section 5). Reached only through the
 * access gate. FIX-MGMT-001 gives it no data: each later Management row adds its own screen and its
 * own navigation entry. The text is a placeholder marked not for release.
 *
 * Every page is a client component with no data (a scan enforces it): the gate is client side, so a
 * server component's output would travel in the document to a visitor who is not admitted. Protected
 * data is read through the API, which authorises it, and never rendered on the server.
 */
export default function ManagementHome() {
  return (
    <>
      <h1>Management</h1>
      <p>No management screens are available yet. (Placeholder text, not for release.)</p>
    </>
  );
}
