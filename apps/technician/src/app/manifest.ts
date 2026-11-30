import type { MetadataRoute } from 'next';

import { MANIFEST } from '../lib/pwa/manifest';

/**
 * `/manifest.webmanifest` (FIX-TECH-015 D1): the web app manifest. Next links it from every page.
 * The icons and the short name are placeholders until the owner supplies the brand (OD-TECH-015-02).
 */
export default function manifest(): MetadataRoute.Manifest {
  return MANIFEST;
}
