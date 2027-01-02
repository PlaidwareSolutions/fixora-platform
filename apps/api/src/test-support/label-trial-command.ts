import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { labelTrialCommand } from './label-trial.js';

const root = join(import.meta.dirname, '../../../..');
const git = (...args: string[]) =>
  execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();

/** `pnpm --filter @fixora/api trial:label-set`; see `label-trial.ts` for its rules. */
process.exitCode = await labelTrialCommand({
  args: process.argv.slice(2),
  env: process.env,
  folder: join(homedir(), '.fixora-private'),
  form: join(root, 'docs/implementation/FIX-DIAG-013-label-trial-record.md'),
  // the record itself changes between the approval and the runs
  commit: () =>
    git('status', '--porcelain', '--', '.', ':!docs') === '' ? git('rev-parse', 'HEAD') : undefined,
  fetch: globalThis.fetch,
  write: (text) => process.stdout.write(text),
});
