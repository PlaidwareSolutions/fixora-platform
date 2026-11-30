import type { MetadataRoute } from 'next';

/**
 * The technician app's web app manifest (FIX-TECH-015 D1; Client Experience Standard section 9):
 * installable in standalone display, scoped to the whole origin, starting at the entry screen (a
 * signed-in technician goes on to `/home`). The name is the one the app already shows. The icons and
 * the short name are generated placeholders until the owner supplies the brand (OD-TECH-015-02). No
 * permission, push sender or share target is asked for (push is Wave 7).
 */
export const THEME_COLOR = '#0b5cad';
export const BACKGROUND_COLOR = '#ffffff';

export const MANIFEST: MetadataRoute.Manifest = Object.freeze({
  id: '/',
  name: 'Fixora Technician',
  short_name: 'Fixora Tech',
  description: 'Fixora for technicians.',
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
