import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { EVENT_QUEUE_ROUTES } from '@fixora/platform-queues';
import { describe, expect, test } from 'vitest';

/**
 * FIX-DIAG-007 AC-11: the orchestrator is built and not switched on. No event is routed to the
 * `ai-media` queue, no environment example or Railway file names the orchestrator, and no deployed
 * start-up passes the option that turns it on.
 */
const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..');

describe('the orchestrator is not switched on anywhere', () => {
  test('no event type is routed to a queue', () => {
    expect(Object.keys(EVENT_QUEUE_ROUTES)).toEqual([]);
  });

  test('no environment example, deploy file or start-up names the analysis option or its settings', () => {
    const files = [
      join(root, 'apps', 'ai-worker', '.env.example'),
      join(root, 'apps', 'ai-worker', 'src', 'main.ts'),
    ];
    for (const dir of ['deploy']) {
      const walk = (path: string): string[] =>
        readdirSync(path, { withFileTypes: true }).flatMap((e) =>
          e.isDirectory() ? walk(join(path, e.name)) : [join(path, e.name)],
        );
      if (existsSync(join(root, dir))) files.push(...walk(join(root, dir)));
    }
    let read = 0;
    for (const file of files) {
      if (!existsSync(file)) continue;
      read += 1;
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(
        /callTimeoutMs|providerAttempts|DIAGNOSTIC_CASE_SUBMITTED|analysis:/,
      );
    }
    expect(read).toBeGreaterThan(2);
  });
});
