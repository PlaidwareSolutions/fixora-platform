import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { EVENT_QUEUE_ROUTES } from '@fixora/platform-queues';
import { describe, expect, test } from 'vitest';

import { PRODUCTION_PROVIDER_TERMS_SIGNED } from './real-provider/index.js';

/**
 * FIX-DIAG-007 AC-11, as narrowed by FIX-DIAG-009 (plan D-2, D-5, D-6): AI analysis is built and
 * **not** switched on anywhere. Since FIX-DIAG-009 the two Diagnosis events are routed to `ai-media`
 * and a deployment may switch on the route-only orchestration (videos checked, every case to a
 * person); no start-up, environment example or Railway file names a provider setting, and every
 * manifest still selects the provider `none`.
 */
const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..');

describe('AI analysis is not switched on anywhere', () => {
  test('exactly the two Diagnosis events the AI worker consumes are routed to ai-media, and both stay on core-jobs too', () => {
    expect(EVENT_QUEUE_ROUTES).toEqual({
      'fixora.diagnosis_ai.media_uploaded': ['core-jobs', 'ai-media'],
      'fixora.diagnosis_ai.diagnostic_case_submitted': ['core-jobs', 'ai-media'],
    });
  });

  test('no environment example, deploy file or start-up names a provider setting of the analysis', () => {
    const files = [
      join(root, 'apps', 'ai-worker', '.env.example'),
      join(root, 'apps', 'ai-worker', 'src', 'main.ts'),
      join(root, 'apps', 'ai-worker', 'src', 'processing.ts'),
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
        /callTimeoutMs|providerAttempts|providerFetch|createRealProvider|consent:|provider:/,
      );
    }
    expect(read).toBeGreaterThan(3);
  });

  test('the switched-on composition is route-only: the one analysis option it names is the mode', () => {
    const text = readFileSync(join(root, 'apps', 'ai-worker', 'src', 'processing.ts'), 'utf8');
    expect(text.match(/analysis:/g)).toEqual(['analysis:']);
    expect(text).toMatch(/analysis: \{ mode: 'route-only' \}/);
    expect(text).not.toMatch(/real-provider|resolveAnalysis/);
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
