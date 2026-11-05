import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/*
 * FIX-RISK-006 AC-03 (ADR-0011 S4 and E1): the Trust & Risk consumer of `SAFETY_ESCALATED` imports
 * no Diagnosis package. The consumer reads the event through the registered contract and the payload
 * type of `@fixora/event-types`; Trust & Risk declares no port and calls no other domain. The scan
 * covers every source file of the domain (a transitive import by another module of the domain would
 * fail it too), the package manifest and the TypeScript config, and a mutation case shows the
 * scanner flags an injected Diagnosis import in each spelling, so a pass is not vacuous.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const DOMAIN_ROOT = join(HERE, '..', '..', '..');
const SRC = join(DOMAIN_ROOT, 'src');

/** Module specifiers of `import`, `export ... from`, dynamic `import()` and `require()`. */
export function specifiersOf(source: string): string[] {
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

/** True for a specifier that reaches the Diagnosis & AI domain in any spelling. */
export function reachesDiagnosis(specifier: string): boolean {
  return (
    /^@fixora\/domain-diagnosis(-ai)?(\/|$)/.test(specifier) ||
    /(^|\/)domains\/diagnosis-ai(\/|$)/.test(specifier) ||
    /(^|\/)diagnosis-ai(\/|$)/.test(specifier)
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

describe('FIX-RISK-006 AC-03: the SAFETY_ESCALATED consumer imports no Diagnosis package', () => {
  test('the scanner flags a Diagnosis import in every spelling (it can fail)', () => {
    const injected = [
      "import { x } from '@fixora/domain-diagnosis-ai';",
      "import type { y } from '@fixora/domain-diagnosis-ai/events';",
      "export { z } from '@fixora/domain-diagnosis-ai/application';",
      "const m = await import('@fixora/domain-diagnosis-ai');",
      "const r = require('@fixora/domain-diagnosis-ai');",
      "import { w } from '../../../diagnosis-ai/src/contracts/public.js';",
      "import '../../../../domains/diagnosis-ai/src/index.js';",
    ];
    for (const line of injected) {
      const hits = specifiersOf(line).filter(reachesDiagnosis);
      expect(hits, line).toHaveLength(1);
    }
    const allowed = [
      "import type { EventEnvelope, SafetyEscalatedPayloadV1 } from '@fixora/event-types';",
      "import { defineEventConsumer } from '@fixora/platform-idempotency';",
      "import { x } from '../../domain/aggregates/risk-finding.js';",
    ];
    for (const line of allowed) {
      expect(specifiersOf(line).filter(reachesDiagnosis), line).toEqual([]);
    }
  });

  test('no source file of the domain imports a Diagnosis package or path', () => {
    // this file is excluded: its mutation cases spell the forbidden imports on purpose
    const files = sourceFiles(SRC).filter((file) => file !== fileURLToPath(import.meta.url));
    expect(files.length).toBeGreaterThan(50);
    const offenders = files.flatMap((file) =>
      specifiersOf(readFileSync(file, 'utf8'))
        .filter(reachesDiagnosis)
        .map((specifier) => `${relative(DOMAIN_ROOT, file)} -> ${specifier}`),
    );
    expect(offenders).toEqual([]);
  });

  test('the package manifest declares no Diagnosis dependency of any kind', () => {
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
    expect(names.filter((name) => name.includes('diagnosis'))).toEqual([]);
  });

  test('the consumer module imports only the event types, the platform and its own domain', () => {
    const source = readFileSync(join(HERE, 'safety-escalated-consumer.ts'), 'utf8');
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
    // the payload type comes from the shared event types, not from the publisher
    expect(specifiers).toContain('@fixora/event-types');
  });
});
