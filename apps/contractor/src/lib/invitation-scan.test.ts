import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * FIX-CON-004 D-3: the one-time link has one door into the app (`splitInvitation`) and no other way
 * out than the screen state. A source scan, as the other contractor scans.
 */
const ROOT = join(import.meta.dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

const files = sources(ROOT).map((path) => ({
  path: path.slice(ROOT.length + 1),
  text: readFileSync(path, 'utf8'),
}));

describe('the one-time invitation link in the source', () => {
  it('is read from the server answer only inside lib/invitation.ts', () => {
    const readers = files.filter(({ text }) => /\bacceptance_link\b/.test(text)).map((f) => f.path);
    expect(readers).toEqual(['lib/invitation.ts']);
  });

  it('is split from the answer before the screen hands it to the command hook', () => {
    const screen = files.find(({ path }) => path === 'components/invite-technician.tsx');
    expect(screen?.text).toMatch(/splitInvitation\(/);
    expect(screen?.text).toMatch(/return split\.answer;/);
  });

  it('is never written to the console, a report or the address bar', () => {
    for (const { path, text } of files) {
      if (path === 'lib/reporting.ts') continue;
      expect(text, path).not.toMatch(/\bconsole\./);
    }
    const screen =
      files.find(({ path }) => path === 'components/invite-technician.tsx')?.text ?? '';
    // every report of the screen names an event and a route and nothing else
    for (const call of screen.match(/reporter\.report\(\{[^}]*\}\)/gs) ?? []) {
      expect(call).not.toMatch(/link|url|token/i);
    }
    expect(screen).not.toMatch(/history\.|location\.(hash|search|href)\s*=|router\.(push|replace)/);
  });
});
