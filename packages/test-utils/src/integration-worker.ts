/**
 * @fixora/test-utils/integration-worker: the Vitest setup file of a package whose integration files
 * run on several workers (`workers` in `defineFixoraIntegrationConfig`). It gives this worker its own
 * `DATABASE_URL` (and, under Redis isolation, `REDIS_URL`) before each test file is imported.
 */
import { applyWorkerEnv } from './integration.js';

applyWorkerEnv();
