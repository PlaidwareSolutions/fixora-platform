import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/**
 * FIX-DIAG-005 AC-05 (hold port): no Wave 2 command or query of this domain references the
 * retention-hold port, so there is no hold failure to close until its first caller
 * (FIX-DIAG-008, deletion). A static scan, not a run of some commands: a command added later that
 * names the port fails here and must add its own failure test (a rejection means "held", S6).
 */
const SRC = fileURLToPath(new URL('../', import.meta.url));

function sources(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sources(path, found);
    else if (entry.name.endsWith('.ts') && !/\.test(-support)?\.ts$/.test(entry.name))
      found.push(path);
  }
  return found;
}

const NAMES = /retentionHold|RetentionHold|isHeld/;

describe('the retention-hold port is referenced by no command or query', () => {
  const files = sources(SRC);

  test('only the port file and the composition entry name it', () => {
    const users = files
      .filter((f) => NAMES.test(readFileSync(f, 'utf8')))
      .map((f) => f.slice(SRC.length));
    expect(users.sort()).toEqual([
      'application/ports/retention-hold.ts',
      'contracts/application.ts',
    ]);
  });

  test('the scan can fail: it sees the port file, and the command folders are scanned', () => {
    expect(files.some((f) => f.endsWith('application/ports/retention-hold.ts'))).toBe(true);
    expect(files.filter((f) => f.includes('application/commands/')).length).toBeGreaterThan(5);
    expect(NAMES.test('await runtime.retentionHold.isHeld(subject)')).toBe(true);
  });

  test('the composition entry only stores the port; no call of it', () => {
    const entry = readFileSync(join(SRC, 'contracts/application.ts'), 'utf8');
    expect(entry).not.toMatch(/\.isHeld\(/);
  });
});
