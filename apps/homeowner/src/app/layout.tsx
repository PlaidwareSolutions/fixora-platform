import type { Metadata, Viewport } from 'next';
import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';

import { AppShell } from '../components/app-shell';
import { AppProviders } from '../lib/app-context';
import { APPEARANCE_COOKIE, parseAppearance } from '../lib/appearance';
import { THEME_COLOR } from '../lib/pwa/manifest';
import { loadClientSettings } from '../lib/server-settings';
import './globals.css';
import '@fixora/design-system/theme.css';
import '@fixora/design-system/workspace.css';
import './phone.css';
import './screens.css';

// no title here: the app frame names the page of the address (`lib/page-titles.ts`)
export const metadata: Metadata = {
  description: 'Fixora for homeowners.',
  // FIX-HO-018: the manifest is linked by `app/manifest.ts`; iOS reads its own tags and icon
  icons: {
    icon: [{ url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  appleWebApp: { capable: true, title: 'Fixora', statusBarStyle: 'default' },
};

export const viewport: Viewport = {
  themeColor: THEME_COLOR,
};

/**
 * Rendered at request time (FIX-HO-001 D7): the configuration is loaded per request, never at
 * build time, and reading the request headers keeps every page dynamic so the per-request CSP
 * nonce of the proxy reaches Next's inline scripts.
 */
export const dynamic = 'force-dynamic';

export default async function RootLayout({ children }: { readonly children: ReactNode }) {
  await headers();
  const settings = loadClientSettings();
  // the appearance chosen on this device, in the first frame: no script, so nothing to allow in the
  // content security policy and no flash of the other colours
  const appearance = parseAppearance((await cookies()).get(APPEARANCE_COOKIE)?.value);
  return (
    <html lang="en" data-theme={appearance === 'system' ? undefined : appearance}>
      <body>
        <AppProviders settings={settings}>
          <AppShell>{children}</AppShell>
        </AppProviders>
      </body>
    </html>
  );
}
