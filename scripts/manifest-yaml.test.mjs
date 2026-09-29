/**
 * FIX-REPO-004 tests for the constrained YAML reader: every construct the manifests and the
 * canonical event registry use is accepted, every construct outside the subset is rejected with
 * the line that caused it, and the committed manifests and registry are readable.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { YamlSubsetError, parseYamlSubset } from './manifest-yaml.mjs';
import { APPROVED_DOMAINS, EVENT_REGISTRY_PATH } from './validate-workspace.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

const rejects = (text, line, pattern) => {
  assert.throws(
    () => parseYamlSubset(text),
    (error) => {
      assert.ok(error instanceof YamlSubsetError, `expected YamlSubsetError, got ${error}`);
      assert.equal(error.line, line);
      assert.match(error.message, pattern);
      return true;
    },
  );
};

describe('FIX-REPO-004 manifest YAML subset reader', () => {
  test('reads nested maps, sequences of scalars and typed scalars', () => {
    const parsed = parseYamlSubset(
      [
        'domain: commerce',
        'version: 1',
        'enabled: true',
        'disabled: false',
        'nothing: ~',
        'negative: -3',
        'decimal: 1.5',
        'owns:',
        '  schema: commerce',
        '  entities:',
        '    - Payment',
        '    - Refund',
        'empty_list: []',
        'empty_map: {}',
      ].join('\n'),
    );
    assert.deepEqual(parsed, {
      domain: 'commerce',
      version: 1,
      enabled: true,
      disabled: false,
      nothing: null,
      negative: -3,
      decimal: '1.5',
      owns: { schema: 'commerce', entities: ['Payment', 'Refund'] },
      empty_list: [],
      empty_map: {},
    });
  });

  test('reads sequences of flat maps at the same indentation as the key and indented', () => {
    const same = parseYamlSubset('events:\n- constant: A\n  owner: x\n- constant: B\n  owner: y\n');
    const indented = parseYamlSubset(
      'events:\n  - constant: A\n    owner: x\n  - constant: B\n    owner: y\n',
    );
    const expected = {
      events: [
        { constant: 'A', owner: 'x' },
        { constant: 'B', owner: 'y' },
      ],
    };
    assert.deepEqual(same, expected);
    assert.deepEqual(indented, expected);
  });

  test('reads a top-level sequence and nested blocks inside sequence items', () => {
    assert.deepEqual(parseYamlSubset('- one\n- two\n'), ['one', 'two']);
    assert.deepEqual(parseYamlSubset('items:\n  -\n    name: a\n    tags:\n      - t\n'), {
      items: [{ name: 'a', tags: ['t'] }],
    });
  });

  test('reads quoted scalars with escapes and keeps reserved characters inside quotes', () => {
    const parsed = parseYamlSubset(
      [
        "single: 'It''s: quoted # not a comment'",
        'double: "line\\nbreak \\"quoted\\" [not flow]"',
        'plain: Automation failure creates or links an `OpsCase`.',
        'url: docs/04-domains/07-commerce.md',
      ].join('\n'),
    );
    assert.deepEqual(parsed, {
      single: "It's: quoted # not a comment",
      double: 'line\nbreak "quoted" [not flow]',
      plain: 'Automation failure creates or links an `OpsCase`.',
      url: 'docs/04-domains/07-commerce.md',
    });
  });

  test('ignores comments and blank lines', () => {
    const parsed = parseYamlSubset(
      '# header\n\na: 1 # trailing\n\n# between\nb:\n  # inside\n  - x\n',
    );
    assert.deepEqual(parsed, { a: 1, b: ['x'] });
  });

  test('rejects tabs, document markers and bare scalar documents', () => {
    rejects('a:\tb', 1, /tabs/);
    rejects('---\na: 1', 1, /document markers/);
    rejects('just a scalar', 1, /expected "key: value"/);
    rejects('key with space: 1', 1, /expected "key: value"/);
    rejects('', 1, /empty/);
  });

  test('rejects flow collections, anchors, aliases, tags and block scalars', () => {
    rejects('a: [1, 2]', 1, /unsupported syntax "\["/);
    rejects('a: {b: 1}', 1, /unsupported syntax "\{"/);
    rejects('a: &anchor 1', 1, /unsupported syntax "&"/);
    rejects('a: *alias', 1, /unsupported syntax "\*"/);
    rejects('a: !!str 1', 1, /unsupported syntax "!"/);
    rejects('a: |\n  text', 2, /multi-line scalars/);
    rejects('a: >\n  text', 2, /multi-line scalars/);
  });

  test('rejects duplicate keys, empty values, multi-line scalars and stray indentation', () => {
    rejects('a: 1\na: 2', 2, /duplicate key "a"/);
    rejects('a:', 1, /has no value/);
    rejects('a:\nb: 1', 1, /has no value/);
    rejects('a: 1\n  b: 2', 2, /multi-line scalars/);
    rejects('list:\n  - x\n    y', 3, /multi-line scalars/);
    rejects('a:\n  b: 1\n c: 2', 3, /unexpected indentation/);
    rejects('a:\n  - x\n  b: 1', 3, /unexpected indentation/);
    rejects('- x\nb: 1', 2, /unexpected content/);
    rejects('items:\n  -\n', 2, /empty sequence item/);
  });

  test('rejects malformed quoted scalars', () => {
    rejects("a: 'unterminated", 1, /single-quoted/);
    rejects("a: 'bad ' quote'", 1, /single-quoted/);
    rejects('a: "unterminated', 1, /double-quoted/);
    rejects('a: "bad \\x escape"', 1, /unsupported escape/);
  });

  test('reads the canonical event registry and every committed domain manifest', () => {
    const registry = parseYamlSubset(readFileSync(join(repoRoot, EVENT_REGISTRY_PATH), 'utf8'));
    assert.equal(registry.version, 1);
    assert.ok(Array.isArray(registry.events) && registry.events.length > 0);
    assert.ok(registry.events.every((event) => typeof event.constant === 'string'));
    for (const domain of APPROVED_DOMAINS) {
      const path = join(repoRoot, 'domains', domain.dir, 'manifest.yaml');
      assert.ok(existsSync(path), `${domain.dir} has a manifest`);
      const manifest = parseYamlSubset(readFileSync(path, 'utf8'));
      assert.equal(manifest.domain, domain.dir);
      assert.equal(manifest.owns.schema, domain.schema);
    }
  });
});
