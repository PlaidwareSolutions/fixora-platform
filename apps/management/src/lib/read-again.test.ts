import { withReadAgain } from '@fixora/staff-shell';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string): string =>
  readFileSync(new URL(`./${path}/refusals.ts`, import.meta.url), 'utf8');

describe('the refusals that say that a page was read again', () => {
  it.each([
    'ai',
    'analytics',
    'campaigns',
    'commands',
    'config',
    'ecosystem',
    'flags',
    'geography',
    'policies',
    'trades',
    'users',
  ])('%s: every one can say that the read is running or did not answer', (path) => {
    const bodies = read(path).match(/body: ('|").*?\1,\n/g) ?? [];
    const claims = bodies.filter((body) => /(was|were) read again/.test(body));
    expect(claims.length).toBeGreaterThan(0);
    for (const body of claims) {
      expect(withReadAgain(body, 'landed')).toBe(body);
      for (const read of ['running', 'failed', 'unsaid'] as const)
        expect(withReadAgain(body, read), read).not.toMatch(
          /(was|were) read again|[Cc]heck (what|its|it as|the list)|shown now|runs now/,
        );
    }
  });
});
