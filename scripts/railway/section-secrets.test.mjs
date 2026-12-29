/**
 * The names the Railway rules hold as secrets, against the real configuration sections (FIX-VS-012
 * Part 2b review). The rules read the section sources as text, without a build; here every section of
 * the repository is loaded from its own source and its fields are asked. A secret the text does not
 * show (a field built in another file, a section `SECTION_SOURCES` does not list) fails this test.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ALLOWED_REFERENCES, SECTION_SOURCES, declaredSecretKeys } from './rules.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The source of a workspace package's entry point, from the build output its `exports` name. */
function workspaceSource(specifier, parentUrl) {
  const [scope, name, ...rest] = specifier.split('/');
  let dir = dirname(fileURLToPath(parentUrl));
  while (!existsSync(join(dir, 'node_modules', scope, name))) {
    if (dirname(dir) === dir) throw new Error(`${specifier} is not installed`);
    dir = dirname(dir);
  }
  const root = realpathSync(join(dir, 'node_modules', scope, name));
  const { exports } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const entry = exports[['.', ...rest].join('/')];
  const built = typeof entry === 'string' ? entry : entry.default;
  return join(root, built.replace('/dist/', '/src/').replace(/\.js$/, '.ts'));
}

// The workspace's own sources, not its build output: CI runs this before it builds anything.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@fixora/')) {
      const url = pathToFileURL(workspaceSource(specifier, context.parentURL)).href;
      return { url, shortCircuit: true };
    }
    if (/^\.{1,2}\/.*\.js$/.test(specifier) && context.parentURL?.endsWith('.ts')) {
      const url = new URL(specifier.replace(/\.js$/, '.ts'), context.parentURL);
      if (existsSync(url)) return { url: url.href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.startsWith(pathToFileURL(repoRoot).href) || !url.endsWith('.ts')) {
      return next(url, context);
    }
    const source = stripTypeScriptTypes(readFileSync(fileURLToPath(url), 'utf8'), {
      mode: 'transform',
    });
    return { format: 'module', source, shortCircuit: true };
  },
});

const DEFINES = /\bdefine(?:Public)?Section\s*(?:<[^()]*>)?\(\s*['"`]/g;
const SKIPPED = new Set(['node_modules', 'dist', '.next', '.turbo']);

/** Every non-test source that defines a section, with how many it defines. */
function sectionFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return SKIPPED.has(entry.name) ? [] : sectionFiles(path);
    if (!/\.tsx?$/.test(entry.name) || /\.(test|d)\.tsx?$/.test(entry.name)) return [];
    const defined = readFileSync(path, 'utf8').match(DEFINES)?.length ?? 0;
    return defined === 0 ? [] : [{ path, defined }];
  });
}

const isSection = (value) =>
  value !== null &&
  typeof value === 'object' &&
  value.fields !== null &&
  typeof value.fields === 'object' &&
  Object.values(value.fields).every((field) => field?.spec !== undefined);

describe('the secrets the Railway rules know are the ones the sections declare', () => {
  const files = ['apps', 'domains', 'packages', 'platform'].flatMap((dir) =>
    sectionFiles(join(repoRoot, dir)),
  );

  test('every section of the repository is loaded, and none holds a secret the rules do not know', async () => {
    const found = files.map(({ path }) => relative(repoRoot, path));
    for (const source of Object.values(SECTION_SOURCES)) assert.ok(found.includes(source), source);
    const real = new Set();
    for (const { path, defined } of files) {
      const sections = Object.values(await import(pathToFileURL(path).href)).filter(isSection);
      const where = relative(repoRoot, path);
      assert.ok(sections.length >= defined, `${where} defines a section it does not export`);
      for (const { fields } of sections) {
        for (const [key, field] of Object.entries(fields)) if (field.spec.secret) real.add(key);
      }
    }
    // the two addresses are Railway references with a rule of their own
    const addresses = Object.keys(ALLOWED_REFERENCES);
    for (const key of addresses) assert.ok(real.delete(key), `${key} is a secret field`);
    assert.deepEqual([...declaredSecretKeys(repoRoot)].sort(), [...real].sort());
  });
});
