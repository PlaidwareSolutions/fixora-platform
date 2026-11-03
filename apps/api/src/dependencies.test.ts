import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/*
 * FIX-RISK-004 hand-off H-4, closed for the API by FIX-HOME-004 (whose bootstrap composes the outbox
 * over `@fixora/platform-events` and `@fixora/platform-outbox` at runtime): every `@fixora/*`
 * package a runtime module of this deployable imports is declared under `dependencies`, never only
 * under `devDependencies`, so the production install (`pnpm install --prod`) resolves it. The same
 * check guards `apps/worker` (`apps/worker/src/dependencies.test.ts`). Test files, test-support
 * modules and the `test-support` directory are left out; a `/testing` entry is test-only by
 * contract.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

function runtimeModules(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'test-support') found.push(...runtimeModules(path));
    } else if (
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.test-support.ts')
    ) {
      found.push(path);
    }
  }
  return found;
}

function workspaceImports(source: string): string[] {
  return [...source.matchAll(/from\s+'(@fixora\/[a-z0-9-]+)(?:\/[^']*)?'/g)].map(
    (match) => match[1] ?? '',
  );
}

describe('fixora-api runtime dependencies (FIX-RISK-004 H-4)', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const dependencies = new Set(Object.keys(manifest.dependencies ?? {}));

  test('every @fixora package a runtime module imports is a dependency, not only a devDependency', () => {
    const missing = new Map<string, string[]>();
    for (const file of runtimeModules(HERE)) {
      for (const name of workspaceImports(readFileSync(file, 'utf8'))) {
        if (!dependencies.has(name)) {
          missing.set(name, [...(missing.get(name) ?? []), relative(HERE, file)]);
        }
      }
    }
    expect(Object.fromEntries(missing)).toEqual({});
  });

  test('the outbox composition: platform-events and platform-outbox are runtime dependencies of the bootstrap', () => {
    const imports = workspaceImports(readFileSync(join(HERE, 'bootstrap.ts'), 'utf8'));
    for (const name of ['@fixora/platform-events', '@fixora/platform-outbox']) {
      expect(imports).toContain(name);
      expect(dependencies.has(name)).toBe(true);
      expect(Object.keys(manifest.devDependencies ?? {})).not.toContain(name);
    }
  });
});
