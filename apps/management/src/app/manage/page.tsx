'use client';

import { ManagementHome } from '../../components/management-home';

/**
 * `/manage`, the Management home (Management App Specification section 5). Reached only through the
 * access gate; it links the screens the server's permission list allows (FIX-MGMT-002 D-1).
 *
 * Every page is a client component with no data (a scan enforces it): the gate is client side, so a
 * server component's output would travel in the document to a visitor who is not admitted. Protected
 * data is read through the API, which authorises it, and never rendered on the server.
 */
export default function ManagementHomePage() {
  return <ManagementHome />;
}
