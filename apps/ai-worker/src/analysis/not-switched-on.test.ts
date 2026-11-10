import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { EVENT_QUEUE_ROUTES } from '@fixora/platform-queues';
import { describe, expect, test } from 'vitest';

import { PRODUCTION_PROVIDER_TERMS_SIGNED } from './real-provider/index.js';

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

  test('Part 2: the real provider is off in every environment file, and production cannot have it', () => {
    const dir = join(root, 'deploy', 'railway');
    const manifests = readdirSync(dir).filter((name) => name.endsWith('.json'));
    expect(manifests.length).toBeGreaterThanOrEqual(2);
    for (const name of manifests) {
      const manifest = JSON.parse(readFileSync(join(dir, name), 'utf8')) as {
        services: { name: string; variables?: Record<string, string> }[];
      };
      for (const service of manifest.services) {
        const variables = service.variables ?? {};
        const provider = variables.DIAGNOSIS_AI_PROVIDER;
        if (service.name === 'fixora-ai-worker') expect(provider, name).toBe('none');
        else expect(provider, `${name} ${service.name}`).toBeUndefined();
        for (const key of Object.keys(variables)) {
          expect(key, `${name} ${service.name}`).not.toMatch(/ANTHROPIC|_VERSION_ID$/);
        }
      }
    }
    // OD-W2-09: the terms are not signed; flipping this is a reviewed change with the evidence
    expect(PRODUCTION_PROVIDER_TERMS_SIGNED).toBe(false);
  });
});
