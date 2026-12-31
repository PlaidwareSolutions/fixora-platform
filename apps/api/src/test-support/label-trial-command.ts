import { homedir } from 'node:os';
import { join } from 'node:path';

import { labelTrialCommand } from './label-trial.js';

/** `pnpm --filter @fixora/api trial:label-set`; see `label-trial.ts` for its rules. */
process.exitCode = await labelTrialCommand({
  args: process.argv.slice(2),
  env: process.env,
  folder: join(homedir(), '.fixora-private'),
  form: join(
    import.meta.dirname,
    '../../../../docs/implementation/FIX-DIAG-013-label-trial-record.md',
  ),
  fetch: globalThis.fetch,
  write: (text) => process.stdout.write(text),
});
