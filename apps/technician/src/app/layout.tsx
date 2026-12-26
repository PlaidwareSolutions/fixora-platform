import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';

import { AppShell } from '../components/app-shell';
import { AppProviders } from '../lib/app-context';
import { THEME_COLOR } from '../lib/pwa/manifest';
import { loadClientSettings } from '../lib/server-settings';
import './globals.css';
import '@fixora/design-system/theme.css';
import '@fixora/design-system/workspace.css';
import './screens.css';

export const metadata: Metadata = {
  title: 'Fixora Technician',
  description: 'Fixora for technicians.',
  // FIX-TECH-015 D1: the manifest is linked by `app/manifest.ts`; iOS reads its own tags and icon
  icons: {
    icon: [{ url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  appleWebApp: { capable: true, title: 'Fixora Tech', statusBarStyle: 'default' },
};

export const viewport: Viewport = {
  themeColor: THEME_COLOR,
};

/**
 * Rendered at request time (FIX-TECH-001 D2): the configuration is loaded per request, never at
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
          <AppShell>{children}</AppShell>
        </AppProviders>
      </body>
    </html>
  );
}
