import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = join(here, '..');
const require = createRequire(import.meta.url);
const tsc = require.resolve('typescript/bin/tsc');

function readPreset(name) {
  return JSON.parse(readFileSync(join(packageRoot, name), 'utf8'));
}

function compileFixture(name) {
  const run = spawnSync(process.execPath, [tsc, '-p', join(here, 'fixtures', name)], {
    encoding: 'utf8',
  });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

describe('@fixora/tsconfig presets', () => {
  test('a clean library compiles under library.json', () => {
    const result = compileFixture('clean');
    expect(result.output).toBe('');
    expect(result.status).toBe(0);
  });

  test('unchecked index access and exact optional properties are rejected', () => {
    const result = compileFixture('strict-violation');
    expect(result.status).not.toBe(0);
    expect(result.output).toContain('TS2322');
    expect(result.output).toContain('TS2375');
  });

  test('a relative import without an explicit extension is rejected under nodenext', () => {
    const result = compileFixture('missing-extension');
    expect(result.status).not.toBe(0);
    expect(result.output).toContain('TS2835');
  });

  test('base.json is strict and uses no option that TypeScript 7 removes', () => {
    const options = readPreset('base.json').compilerOptions;
    expect(options.strict).toBe(true);
    expect(options.noUncheckedIndexedAccess).toBe(true);
    expect(options.exactOptionalPropertyTypes).toBe(true);
    expect(options.verbatimModuleSyntax).toBe(true);
    expect(options).not.toHaveProperty('baseUrl');
    expect(['node', 'node10', 'classic']).not.toContain(options.moduleResolution);
    expect(options.module).toBe('nodenext');
  });

  test('library.json keeps Node.js globals out so shared code stays browser-safe', () => {
    expect(readPreset('library.json').compilerOptions.types).toEqual([]);
    expect(readPreset('node.json').compilerOptions.types).toEqual(['node']);
  });
});
