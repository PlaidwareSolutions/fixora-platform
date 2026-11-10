import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

/**
 * FIX-DIAG-008 (ADR-0017) pins the NEW truth here: the hold check of a deletion lives in Trust &
 * Risk's consumer (`trust-risk.deletion-requested` and its sweep, in Trust & Risk's own schema), not
 * in Diagnosis. Diagnosis therefore never asks the hold port: no command, query, consumer or
 * deletion operation of this domain references `RetentionHoldPort`, `isHeld` or `GetRetentionHolds`.
 * The port stays declared (FIX-DIAG-002 D-2) and is retired, unused, by ADR-0017; removing it touches
 * the API and worker compositions and is left to a cleanup. A static scan, not a run of some
 * commands: code added later that names the port fails here, and must answer to ADR-0017 first.
 * (This replaces the FIX-DIAG-005 AC-05 form, which expected FIX-DIAG-008 to be the port's first
 * caller.)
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

  test('the deletion operations name no Trust & Risk import and no hold read: the veto is an event answer', () => {
    const deletion = files.filter((file) =>
      /deletion-(operations|consumers|events|retention)\.ts$/.test(file),
    );
    expect(deletion.map((file) => file.slice(SRC.length)).sort()).toEqual([
      'application/commands/deletion-consumers.ts',
      'application/commands/deletion-events.ts',
      'application/commands/deletion-operations.ts',
      'application/commands/deletion-retention.ts',
    ]);
    for (const file of deletion) {
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/domain-trust-risk|getRetentionHolds|\bisHeld\b/);
    }
  });
});
