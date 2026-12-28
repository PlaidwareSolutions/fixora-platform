import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { PLACEHOLDER, Placeholder } from './placeholder';

const SRC = resolve(import.meta.dirname, '..');

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.(test|test-support)\./.test(entry.name) ? [path] : [];
  });

describe('unfinished wording (owner decision 2026-12-26)', () => {
  it('is one quiet word a person reads after the text', () => {
    expect(renderToStaticMarkup(<Placeholder status="not-for-release" />)).toBe(
      `<small class="placeholder" data-status="not-for-release" data-testid="not-for-release">${PLACEHOLDER}</small>`,
    );
  });

  it('no text of the app says how unfinished it is in another way', () => {
    // the one exception is a founder decision (FD-13 statement 4, round 16): `lib/records/words.ts`
    // holds the label of the interim record and sign-off wording
    const files = sources(SRC).filter((file) => !file.endsWith('/lib/records/words.ts'));
    expect(files.length).toBeGreaterThan(100);
    const found = files.filter((file) =>
      /not for release|\btest version|pending counsel|placeholder (?:text|wording|purpose)/i.test(
        readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, ''),
      ),
    );
    expect(found).toEqual([]);
  });
});
