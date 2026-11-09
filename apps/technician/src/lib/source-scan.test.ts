import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { CONTEXT_OPERATIONS } from './context';

/**
 * FIX-TECH-001 source scans: the app calls only the three self-scoped operations, decides from no
 * role key, holds no policy and stores nothing of the person beyond the session adapter.
 */
const SRC = resolve(import.meta.dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.test(?:-support)?\.tsx?$/.test(entry.name)
      ? [full]
      : [];
  });
}
const files = sources(SRC);
const code = (file: string): string =>
  readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('FIX-TECH-001 source scans', () => {
  it('finds the modules it is meant to scan', () => {
    expect(files.length).toBeGreaterThanOrEqual(15);
  });

  it('calls no operation outside the three self-scoped reads and the one invitation acceptance', () => {
    const named = new Set<string>();
    for (const file of files) {
      for (const match of code(file).matchAll(/\.call\(\s*'([A-Za-z]+)'/g))
        named.add(match[1] ?? '');
    }
    // the only write: accepting the person's own invitation (the invitation acceptance screen)
    expect([...named].sort()).toEqual(
      [...CONTEXT_OPERATIONS, 'acceptOrganizationInvitation'].sort(),
    );
  });

  it('never reads role keys and names no administrator or staff route', () => {
    for (const file of files) {
      const text = code(file);
      expect(text, file).not.toMatch(/role_keys|roleKeys|household_role/);
      expect(text, file).not.toMatch(/\/api\/v1\/(manage|contractors\/\{)/);
    }
  });

  it('writes the profile to no storage', () => {
    for (const file of files) {
      expect(code(file), file).not.toMatch(/localStorage|indexedDB|document\.cookie/);
    }
  });

  it('keeps the invitation secret out of storage, reports and the router', () => {
    const screen = code(join(SRC, 'components/invitation-acceptance.tsx'));
    const lib = code(join(SRC, 'lib/invitation.ts'));
    for (const text of [screen, lib]) {
      expect(text).not.toMatch(/sessionStorage|localStorage|indexedDB|document\.cookie/);
      expect(text).not.toMatch(/router\.(push|replace)|searchParams|useSearchParams/);
    }
    // no report call carries the secret: reports name only the fixed fields
    expect(screen).not.toMatch(/report\([^)]*\b(token|secret)\b/s);
  });
});
