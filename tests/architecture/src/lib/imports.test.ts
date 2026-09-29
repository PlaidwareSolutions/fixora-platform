import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';

import { type ParsedImports, createParseProgram, extractImports } from './imports.js';

const dir = mkdtempSync(join(tmpdir(), 'fixora-imports-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function parse(name: string, text: string): ParsedImports {
  const path = join(dir, name);
  writeFileSync(path, text);
  const program = createParseProgram([path]);
  const sourceFile = program.getSourceFile(path);
  if (sourceFile === undefined) throw new Error(`not parsed: ${name}`);
  return extractImports(program, sourceFile);
}

describe('extractImports', () => {
  test('every recognised import form is found with its line and type-only flag', () => {
    const text = [
      "import a from 'pkg-a';",
      "import { b } from './b.js';",
      "import type { C } from '../c.js';",
      "export { e } from 'pkg-e';",
      "export type { F } from 'pkg-f';",
      "export * from 'pkg-g';",
      "import h = require('pkg-h');",
      "import type I = require('pkg-i');",
      "const j = await import('pkg-j');",
      "const k = require('pkg-k');",
      "type L = import('pkg-l').L;",
      'export const used = [a, b, h, j, k];',
    ].join('\n');
    const { imports, problems } = parse('forms.ts', text);
    expect(problems).toEqual([]);
    expect(imports).toEqual([
      { specifier: 'pkg-a', line: 1, form: 'import', typeOnly: false },
      { specifier: './b.js', line: 2, form: 'import', typeOnly: false },
      { specifier: '../c.js', line: 3, form: 'import', typeOnly: true },
      { specifier: 'pkg-e', line: 4, form: 'export-from', typeOnly: false },
      { specifier: 'pkg-f', line: 5, form: 'export-from', typeOnly: true },
      { specifier: 'pkg-g', line: 6, form: 'export-from', typeOnly: false },
      { specifier: 'pkg-h', line: 7, form: 'import-equals', typeOnly: false },
      { specifier: 'pkg-i', line: 8, form: 'import-equals', typeOnly: true },
      { specifier: 'pkg-j', line: 9, form: 'dynamic-import', typeOnly: false },
      { specifier: 'pkg-k', line: 10, form: 'require', typeOnly: false },
      { specifier: 'pkg-l', line: 11, form: 'import-type', typeOnly: true },
    ]);
  });

  test('TSX, ESM JavaScript and CommonJS files are parsed', () => {
    const tsx = parse(
      'page.tsx',
      "import { x } from 'pkg-x';\nexport const Page = () => <main>{x}</main>;\n",
    );
    expect(tsx.problems).toEqual([]);
    expect(tsx.imports.map((ref) => ref.specifier)).toEqual(['pkg-x']);

    const mjs = parse('config.mjs', "import { y } from 'pkg-y';\nexport default y;\n");
    expect(mjs.problems).toEqual([]);
    expect(mjs.imports.map((ref) => ref.form)).toEqual(['import']);

    const cjs = parse('legacy.cjs', "const z = require('pkg-z');\nmodule.exports = z;\n");
    expect(cjs.problems).toEqual([]);
    expect(cjs.imports.map((ref) => ref.form)).toEqual(['require']);
  });

  test('a file without imports yields nothing and no problem', () => {
    expect(parse('plain.ts', 'export const plain = 1;\n')).toEqual({ imports: [], problems: [] });
  });

  test('a syntax error is reported as a problem with its line', () => {
    const { problems } = parse('broken.ts', "export const ok = 1;\nimport { from 'pkg';\n");
    expect(problems.length).toBeGreaterThan(0);
    expect(problems[0]?.line).toBe(2);
    expect(problems[0]?.message).toContain('syntax error');
  });

  test('a module specifier that is not a string literal is reported, not ignored', () => {
    const text = [
      "const name = 'pkg';",
      'const m = await import(name);',
      'const n = require(name);',
      'const o = await import();',
      'export { m, n, o };',
    ].join('\n');
    const { imports, problems } = parse('dynamic.ts', text);
    expect(imports).toEqual([]);
    expect(problems.map((problem) => problem.line)).toEqual([2, 3, 4]);
    expect(problems[0]?.message).toContain('dynamic-import');
    expect(problems[1]?.message).toContain('require');
  });
});
