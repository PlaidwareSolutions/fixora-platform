import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/**
 * Source scans of FIX-ENG-006 plan D-2 and D-4 (Constitution section 14; ADR-0020 decision 1).
 * Lexical scans, not proof: the package's own files import no third-party module; the vendor is
 * named only under `src/resend/` of this package and in the two composition modules that select it;
 * only the Resend adapter calls `fetch`; and the test double is named by no production source.
 */
const repository = fileURLToPath(new URL('../../../', import.meta.url));
const own = fileURLToPath(new URL('./', import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name))
    .map((e) => `${e.parentPath}/${e.name}`);
}

function productionSources(): string[] {
  const found: string[] = [];
  for (const root of ['apps', 'domains', 'platform', 'packages']) {
    for (const pkg of readdirSync(`${repository}${root}`, { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue;
      let list: string[];
      try {
        list = files(`${repository}${root}/${pkg.name}/src`);
      } catch {
        continue;
      }
      for (const path of list) {
        if (/\.(test|spec)\.tsx?$|\.test-support\.ts$/.test(path)) continue;
        if (/\/(test-support|node_modules|dist|generated)\//.test(path)) continue;
        found.push(path.slice(repository.length));
      }
    }
  }
  return found;
}

const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

/** The vendor's API, simulator domain, adapter entry and signing scheme (not the words "resend code"). */
const VENDOR = /api\.resend\.com|resend\.dev|notifications\/resend|\bsvix\b|\bcreateResend/i;

/** The composition modules allowed to name the vendor's entry (they select it by configuration). */
const COMPOSERS = [
  'apps/worker/src/email-composition.ts',
  'apps/api/src/composition/email-webhook.ts',
];

describe('FIX-ENG-006: the notification port package', () => {
  test('imports no third-party module (tests may import vitest only)', () => {
    for (const path of files(own)) {
      const source = readFileSync(path, 'utf8');
      for (const match of source.matchAll(/\bfrom\s+'([^']+)'/g)) {
        const name = match[1] ?? '';
        const allowed =
          name.startsWith('.') ||
          name.startsWith('node:') ||
          name.startsWith('@fixora/') ||
          (name === 'vitest' && path.endsWith('.test.ts'));
        expect(allowed, `${path} imports ${name}`).toBe(true);
      }
    }
  });

  test('the vendor is named only by its adapter and the two composition modules', () => {
    const offenders = productionSources().filter((path) => {
      if (path.startsWith('platform/notifications/src/resend/')) return false;
      if (COMPOSERS.includes(path)) return false;
      return VENDOR.test(stripComments(readFileSync(`${repository}${path}`, 'utf8')));
    });
    expect(offenders).toEqual([]);
  });

  test('only the Resend sender calls fetch in this package', () => {
    const callers = files(own)
      .filter((path) => !path.endsWith('.test.ts'))
      .filter((path) => /\bfetch\(/.test(stripComments(readFileSync(path, 'utf8'))))
      .map((path) => path.slice(own.length));
    expect(callers).toEqual([]);
    const sender = stripComments(readFileSync(`${own}resend/provider.ts`, 'utf8'));
    expect(sender).toMatch(/\bhttp\(RESEND_EMAILS_URL/);
  });

  test('no production source names the test double', () => {
    const offenders = productionSources().filter(
      (path) =>
        path !== 'platform/notifications/src/testing.ts' &&
        /createTestEmailProvider|platform-notifications\/testing/.test(
          stripComments(readFileSync(`${repository}${path}`, 'utf8')),
        ),
    );
    expect(offenders).toEqual([]);
  });
});
