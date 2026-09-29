import { APP_ENVIRONMENTS } from '../environments.js';
import { field } from '../fields.js';
import { type SectionValues, definePublicSection } from '../section.js';

/**
 * The public runtime identity a web client may show to browser telemetry (Railway + Cloudflare
 * Deployment Manifest section 9; Client & Experience Architecture Standard sections 28 and 29).
 * Required, no default.
 */
export const publicRuntimeSection = definePublicSection('runtime', {
  PUBLIC_APP_ENV: field.enum(APP_ENVIRONMENTS, {
    description: 'Deployment environment label for browser telemetry',
    owner: 'FIX-PLAT-001',
  }),
});

export type PublicRuntimeConfig = SectionValues<typeof publicRuntimeSection.fields>;
