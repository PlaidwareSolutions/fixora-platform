/**
 * The port accepts and rejects exactly what `scripts/manifest-yaml.mjs` does: these cases replay
 * `scripts/manifest-yaml.test.mjs` (FIX-REPO-004) one for one, plus the prototype-safety and
 * no-echo cases the port adds.
 */
import { describe, expect, test } from 'vitest';

import { YamlSubsetError, parseYamlSubset } from './yaml-subset.js';

function rejects(text: string, line: number, pattern: RegExp): void {
  let caught: unknown;
  try {
    parseYamlSubset(text);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(YamlSubsetError);
  const error = caught as YamlSubsetError;
  expect(error.line).toBe(line);
  expect(error.message).toMatch(pattern);
}

describe('YAML subset reader (port of scripts/manifest-yaml.mjs)', () => {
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
    expect(parsed).toEqual({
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
    expect(same).toEqual(expected);
    expect(indented).toEqual(expected);
  });

  test('reads a top-level sequence and nested blocks inside sequence items', () => {
    expect(parseYamlSubset('- one\n- two\n')).toEqual(['one', 'two']);
    expect(parseYamlSubset('items:\n  -\n    name: a\n    tags:\n      - t\n')).toEqual({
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
    expect(parsed).toEqual({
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
    expect(parsed).toEqual({ a: 1, b: ['x'] });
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
    rejects('a: 1\na: 2', 2, /duplicate key/);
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

  test('a diagnostic names the line and rule but never echoes input content', () => {
    const marker = 'SECRET-MARKER-7d1e';
    const cases: readonly [string, number][] = [
      [`${marker} text`, 1],
      [`${marker}: 1\n${marker}: 2`, 2],
      [`a: 1\n  ${marker}: 2`, 2],
      [`a:\n  b: 1\n ${marker}: 2`, 3],
      [`- x\n${marker}: 1`, 2],
      [`key with ${marker}: 1`, 1],
      [`${marker}:`, 1],
      [`${marker}:\nb: 1`, 1],
      [`a: "${marker} \\q"`, 1],
      [`a: [${marker}]`, 1],
      [`list:\n  - x\n    ${marker}`, 3],
    ];
    for (const [text, line] of cases) {
      let caught: unknown;
      try {
        parseYamlSubset(text);
      } catch (error) {
        caught = error;
      }
      expect(caught, text).toBeInstanceOf(YamlSubsetError);
      const error = caught as YamlSubsetError;
      expect(error.line, text).toBe(line);
      expect(error.message, text).toMatch(new RegExp(`^line ${String(line)}: `));
      expect(error.message, text).not.toContain(marker);
    }
  });

  test('a __proto__ key is an own data property, never a prototype change', () => {
    const parsed = parseYamlSubset('__proto__: polluted\nother: 1\n') as Record<string, unknown>;
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
    expect(Object.hasOwn(parsed, '__proto__')).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
