import { APP_ENVIRONMENTS, NODE_ENVIRONMENTS } from '../environments.js';
import { field } from '../fields.js';
import { type SectionValues, defineSection } from '../section.js';

const OWNER = 'FIX-PLAT-001';

/**
 * The server runtime identity every deployable carries (Initial Deployment Specification sections
 * 30 and 45; Railway + Cloudflare Deployment Manifest sections 7 and 20; Day-4 Target Architecture
 * section 38): environment, Node.js mode, service name and service version. All four are required
 * and have no default: a process that does not know what it is does not start.
 */
export const runtimeSection = defineSection('runtime', {
  APP_ENV: field.enum(APP_ENVIRONMENTS, { description: 'Deployment environment', owner: OWNER }),
  NODE_ENV: field.enum(NODE_ENVIRONMENTS, { description: 'Node.js runtime mode', owner: OWNER }),
  SERVICE_NAME: field.string({
    description: 'Railway service name of this deployable (Deployment Manifest section 13)',
    owner: OWNER,
  }),
  SERVICE_VERSION: field.string({
    description: 'Build or release identifier of the running code, for logs and telemetry',
    owner: OWNER,
  }),
});

export type RuntimeConfig = SectionValues<typeof runtimeSection.fields>;
