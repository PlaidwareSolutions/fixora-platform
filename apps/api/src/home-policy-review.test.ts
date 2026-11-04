import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/**
 * FIX-HOME-005 part A: the policy applicability review and the source scans (plan decisions D2, D5;
 * section 1.2.3; AC-09). No Wave 1 Home Intelligence command is policy-governed (ADR-0010; founder
 * OD-HOME-006-01: an out-of-area `CreateProperty` succeeds with a null market, proved by
 * `home-geography` AC-04), so the domain declares no `EvaluatePolicy` port and no Trust & Risk
 * provider, and no Home module imports the policy or feature-flag platform packages: no route
 * branches authorization on a flag (Constitution section 13). The matrix and its test support set
 * actors up through permission keys, never role names (ADR-0012 R10).
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const DOMAIN = join(ROOT, 'domains', 'home-intelligence');

function typescriptFiles(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...typescriptFiles(path));
    else if (entry.name.endsWith('.ts')) found.push(path);
  }
  return found;
}

/** The `ports` block of the manifest: its lines up to the next top-level key. */
function manifestPorts(manifest: string): string[] {
  const lines = manifest.split('\n');
  const start = lines.findIndex((line) => line === 'ports:');
  if (start < 0) return [];
  const block: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^[a-z_]+:/.test(line)) break;
    if (line.trim() !== '' && !line.trim().startsWith('#')) block.push(line.trim());
  }
  return block;
}

/** Every Home Intelligence module of the API and the domain, tests included. */
const HOME_MODULES: readonly string[] = [
  ...typescriptFiles(join(DOMAIN, 'src')),
  join(HERE, 'routes', 'home.ts'),
  join(HERE, 'composition', 'home-intelligence.ts'),
  join(HERE, 'composition', 'waitlist-consent.ts'),
];

describe('FIX-HOME-005 policy applicability review', () => {
  test('AC-09: the manifest declares no EvaluatePolicy port and no Trust & Risk provider; its only port is the consent query', () => {
    const manifest = readFileSync(join(DOMAIN, 'manifest.yaml'), 'utf8');
    expect(manifest).not.toMatch(/EvaluatePolicy/);
    expect(manifestPorts(manifest)).toEqual([
      '- port: WaitlistConsent',
      'provider: customer-identity',
      'operation: GetEffectiveConsent',
      'kind: query',
    ]);
  });

  test('AC-09: the domain package depends on no policy, feature-flag or Trust & Risk package', () => {
    const manifest = JSON.parse(readFileSync(join(DOMAIN, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const names = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
    expect(names.length).toBeGreaterThan(0);
    for (const forbidden of [
      '@fixora/platform-policy',
      '@fixora/platform-feature-flags',
      '@fixora/domain-trust-risk',
    ]) {
      expect(names).not.toContain(forbidden);
    }
  });

  test('AC-09, Constitution section 13: no Home module imports the policy or feature-flag packages or evaluates a policy', () => {
    expect(HOME_MODULES.length).toBeGreaterThan(20);
    for (const path of HOME_MODULES) {
      const source = readFileSync(path, 'utf8');
      const name = relative(ROOT, path);
      expect(source, name).not.toMatch(
        /['"]@fixora\/platform-(policy|feature-flags)(\/[^'"]*)?['"]/,
      );
      expect(source, name).not.toMatch(/['"]@fixora\/domain-trust-risk(\/[^'"]*)?['"]/);
      expect(source, name).not.toMatch(/\bevaluatePolicy\b|\bEvaluatePolicy\b/);
    }
  });

  test('D2, ADR-0012 R10: the matrix suites and their actor support name no role; actors are permission keys', () => {
    const files = [
      'home-matrix.integration.test.ts',
      'home-audit.integration.test.ts',
      'home-concurrency.integration.test.ts',
      'test-support/home-actors.ts',
      'test-support/home-actors-real.ts',
    ];
    for (const file of files) {
      const source = readFileSync(join(HERE, file), 'utf8')
        // comments may name a role to explain it; code may not use one
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      expect(source, file).not.toMatch(
        /['"`](platform_admin|homeowner|household_owner|household_member|market_admin)['"`]/,
      );
      expect(source, file).not.toMatch(/\brole(_key|Key)?\s*[:=]/);
      // provider B's fixtures write the role tables, as FIX-ID-005's suites do; no one else may
      if (file !== 'test-support/home-actors-real.ts') {
        expect(source, file).not.toMatch(/identity\.(roles|role_permissions|role_assignments)/);
      }
    }
  });
});
