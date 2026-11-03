import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/*
 * FIX-RISK-004 review finding R1: every `@fixora/*` package a runtime module of this deployable
 * imports is declared under `dependencies`, never only under `devDependencies`, so the production
 * install (`pnpm install --prod`) resolves it. `@fixora/platform-events` was declared as a
 * development dependency while `bootstrap.ts` imported it at runtime. Test and test-support files
 * are left out; a `/testing` entry is test-only by contract.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

function runtimeModules(): string[] {
  return readdirSync(HERE).filter(
    (name) =>
      name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.test-support.ts'),
  );
}

function workspaceImports(source: string): string[] {
  return [...source.matchAll(/from\s+'(@fixora\/[a-z0-9-]+)(?:\/[^']*)?'/g)].map(
    (match) => match[1] ?? '',
  );
}

describe('fixora-worker runtime dependencies (FIX-RISK-004 R1)', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const dependencies = new Set(Object.keys(manifest.dependencies ?? {}));

  test('every @fixora package a runtime module imports is a dependency, not only a devDependency', () => {
    const missing = new Map<string, string[]>();
    for (const file of runtimeModules()) {
      for (const name of workspaceImports(readFileSync(join(HERE, file), 'utf8'))) {
        if (!dependencies.has(name)) missing.set(name, [...(missing.get(name) ?? []), file]);
      }
    }
    expect(Object.fromEntries(missing)).toEqual({});
  });

  test('the finding itself: @fixora/platform-events is a runtime dependency of the bootstrap', () => {
    expect(workspaceImports(readFileSync(join(HERE, 'bootstrap.ts'), 'utf8'))).toContain(
      '@fixora/platform-events',
    );
    expect(dependencies.has('@fixora/platform-events')).toBe(true);
    expect(Object.keys(manifest.devDependencies ?? {})).not.toContain('@fixora/platform-events');
  });
});
