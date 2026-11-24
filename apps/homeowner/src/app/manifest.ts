import type { MetadataRoute } from 'next';

import { MANIFEST } from '../lib/pwa/manifest';

/**
 * `/manifest.webmanifest` (FIX-HO-018 D1): the web app manifest. Next links it from every page.
 * The icons are placeholders until the owner supplies the brand artwork (OD-HO-018-02).
 */
export default function manifest(): MetadataRoute.Manifest {
  return MANIFEST;
}
