import type { Metadata } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';

import { AppShell } from '../components/app-shell';
import { AppProviders } from '../lib/app-context';
import { OrganizationProvider } from '../lib/organization';
import { loadClientSettings } from '../lib/server-settings';
import './globals.css';
import '@fixora/design-system/theme.css';
import '@fixora/design-system/workspace.css';
import './screens.css';

export const metadata: Metadata = {
  title: 'Fixora for contractors',
  description: 'Fixora for service companies.',
};

/**
 * Rendered at request time (FIX-CON-001 D-1): the configuration is loaded per request, never at
 * build time, and reading the request headers keeps every page dynamic so the per-request CSP
 * nonce of the proxy reaches Next's inline scripts.
 */
export const dynamic = 'force-dynamic';

export default async function RootLayout({ children }: { readonly children: ReactNode }) {
  await headers();
  const settings = loadClientSettings();
  return (
    <html lang="en">
      <body>
        <AppProviders settings={settings}>
          <OrganizationProvider>
            <AppShell>{children}</AppShell>
          </OrganizationProvider>
        </AppProviders>
      </body>
    </html>
  );
}
