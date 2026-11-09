import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/*
 * FIX-RISK-010 (ADR-0011 S4 and E1; the Constitution's "no cross-domain table writes or
 * repository/infrastructure imports"): the Trust & Risk consumer of `CREDENTIAL_EXPIRED` imports no
 * Marketplace Supply package, and nothing in the domain does. The consumer reads the event through
 * the registered contract and the payload type of `@fixora/event-types`; Trust & Risk declares no
 * port and calls no other domain, and Supply reads blocks only through Trust & Risk's own reader. The
 * scan covers every source file of the domain, the package manifest and a mutation case, so a pass
 * is not vacuous. The domain also names no `supply` schema table.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const DOMAIN_ROOT = join(HERE, '..', '..', '..');
const SRC = join(DOMAIN_ROOT, 'src');

/** Module specifiers of `import`, `export ... from`, dynamic `import()` and `require()`. */
function specifiersOf(source: string): string[] {
  const found: string[] = [];
  const patterns = [
    /\bfrom\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\bimport\s+['"]([^'"]+)['"]/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) found.push(match[1] ?? '');
  }
  return found;
}

/** True for a specifier that reaches the Marketplace Supply domain in any spelling. */
function reachesSupply(specifier: string): boolean {
  return (
    /^@fixora\/domain-marketplace-supply(\/|$)/.test(specifier) ||
    /(^|\/)domains\/marketplace-supply(\/|$)/.test(specifier) ||
    /(^|\/)marketplace-supply(\/|$)/.test(specifier)
  );
}

function sourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else if (name.endsWith('.ts')) files.push(path);
  }
  return files;
}

describe('FIX-RISK-010: the CREDENTIAL_EXPIRED consumer imports no Supply package', () => {
  test('the scanner flags a Supply import in every spelling (it can fail)', () => {
    const injected = [
      "import { x } from '@fixora/domain-marketplace-supply';",
      "import type { y } from '@fixora/domain-marketplace-supply/events';",
      "export { z } from '@fixora/domain-marketplace-supply/application';",
      "const m = await import('@fixora/domain-marketplace-supply');",
      "const r = require('@fixora/domain-marketplace-supply');",
      "import { w } from '../../../marketplace-supply/src/contracts/public.js';",
      "import '../../../../domains/marketplace-supply/src/index.js';",
    ];
    for (const line of injected) {
      expect(specifiersOf(line).filter(reachesSupply), line).toHaveLength(1);
    }
    const allowed = [
      "import type { CredentialExpiredPayloadV1, EventEnvelope } from '@fixora/event-types';",
      "import { x } from '../../domain/aggregates/eligibility-block.js';",
    ];
    for (const line of allowed) {
      expect(specifiersOf(line).filter(reachesSupply), line).toEqual([]);
    }
  });

  test('no source file of the domain imports a Supply package or path, or names a supply table', () => {
    // this file is excluded: its mutation cases spell the forbidden imports on purpose
    const files = sourceFiles(SRC).filter((file) => file !== fileURLToPath(import.meta.url));
    expect(files.length).toBeGreaterThan(50);
    const offenders = files.flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      const imports = specifiersOf(text)
        .filter(reachesSupply)
        .map((specifier) => `${relative(DOMAIN_ROOT, file)} -> ${specifier}`);
      // SQL naming a `supply.` table (a code comment may say so; a statement may not)
      const sql = file.endsWith('.test.ts')
        ? []
        : [...text.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+supply\.[a-z_]+/gi)].map(
            (match) => `${relative(DOMAIN_ROOT, file)} -> ${match[0]}`,
          );
      return [...imports, ...sql];
    });
    expect(offenders).toEqual([]);
  });

  test('the package manifest declares no Supply dependency of any kind', () => {
    const manifest = JSON.parse(readFileSync(join(DOMAIN_ROOT, 'package.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    const names = [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ].flatMap((field) => Object.keys((manifest[field] ?? {}) as Record<string, string>));
    expect(names.length).toBeGreaterThan(5);
    expect(names.filter((name) => name.includes('supply'))).toEqual([]);
  });

  test('the consumer module imports only the event types, the platform and its own domain', () => {
    const source = readFileSync(join(HERE, 'credential-expired-consumer.ts'), 'utf8');
    const specifiers = specifiersOf(source);
    expect(specifiers.length).toBeGreaterThan(3);
    for (const specifier of specifiers) {
      const allowed =
        specifier.startsWith('./') ||
        specifier.startsWith('../') ||
        [
          '@fixora/event-types',
          '@fixora/platform-events',
          '@fixora/platform-idempotency',
          '@fixora/shared-types',
        ].includes(specifier);
      expect(allowed, specifier).toBe(true);
    }
    expect(specifiers).toContain('@fixora/event-types');
    // trigger discipline: the four fields it reads, and no credential code, version or expiry
    expect(source).not.toMatch(/\.(credential_code|expires_at|credential_version|status)\b/);
    // a mutation case: the widened scan catches a read through any receiver
    for (const bad of [
      'typed.credential_code',
      'event.payload.expires_at',
      'x.credential_version',
      'p.status',
    ]) {
      expect(/\.(credential_code|expires_at|credential_version|status)\b/.test(bad), bad).toBe(
        true,
      );
    }
  });
});
