'use client';

import { OperationsHome } from '../../components/operations-home';

/**
 * `/ops`, the Operations home (Operations App Specification section 5). Reached only through the
 * access gate, which admits a holder of either surface's key (founder round 32). It links only the
 * queues the person's permission list allows (`OperationsHome`); the other queues are later
 * requirements.
 *
 * Every page is a client component with no data (a scan enforces it): the gate is client side, so a
 * server component's output would travel in the document to a visitor who is not admitted. Protected
 * data is read through the API, which authorises it, and never rendered on the server.
 */
export default function OperationsHomePage() {
  return <OperationsHome />;
}
