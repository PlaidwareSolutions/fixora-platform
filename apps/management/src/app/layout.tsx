import type { Metadata } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';

import { AccessGate } from '@fixora/staff-shell';
import { AppProviders } from '../lib/app-context';
import { loadClientSettings } from '../lib/server-settings';
import './globals.css';
import '@fixora/design-system/theme.css';
import '@fixora/design-system/workspace.css';
import './screens.css';

// no title here: each screen names itself (`PageTitle`)
export const metadata: Metadata = {
  description: 'Fixora management client (highly restricted access).',
  robots: { index: false, follow: false },
};

/**
 * Rendered at request time (FIX-OPSW-001 D1, D9; FIX-MGMT-001 D5): the configuration is loaded per request, never at
 * build time, and reading the request headers keeps every page dynamic so the per-request CSP nonce
 * of the proxy reaches Next's inline scripts. Every page, including one that does not exist, is
 * inside the access gate: deny by default.
 */
export const dynamic = 'force-dynamic';

export default async function RootLayout({ children }: { readonly children: ReactNode }) {
  await headers();
  const settings = loadClientSettings();
  return (
    <html lang="en">
      <body>
        <AppProviders settings={settings}>
          <AccessGate>{children}</AccessGate>
        </AppProviders>
      </body>
    </html>
  );
}
