import type { MetadataRoute } from 'next';

/**
 * The homeowner app's web app manifest (FIX-HO-018 D1; Client Experience Standard section 9):
 * installable in standalone display, scoped to the whole origin, starting at the entry screen
 * (a signed-in person goes on to `/home`). The name is the product name the app already shows.
 * The icons are generated placeholders (a white "F" on the app's accent colour) until the owner
 * supplies the brand artwork (OD-HO-018-02).
 */
export const THEME_COLOR = '#0b5cad';
export const BACKGROUND_COLOR = '#ffffff';

export const MANIFEST: MetadataRoute.Manifest = Object.freeze({
  id: '/',
  name: 'Fixora',
  short_name: 'Fixora',
  description: 'Fixora for homeowners.',
  lang: 'en',
  dir: 'ltr',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: BACKGROUND_COLOR,
  theme_color: THEME_COLOR,
  icons: [
    { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    {
      src: '/icons/icon-maskable-512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'maskable',
    },
  ],
}) as MetadataRoute.Manifest;
