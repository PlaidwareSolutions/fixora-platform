/**
 * FIX-VS-004 Part 2a (founder round 20, D-12, lead-adopted; requirement rule "No mocked server on the
 * exit journey"): a browser spec of an exit journey, `tests/e2e/src/specs/vs-*.spec.ts`, never mocks
 * or stubs the API origin. This scan fails when such a spec, or a `tests/e2e/src` module it imports
 * (followed through re-exports, so the whole harness it reaches), can intercept or replace a request:
 *
 * - Playwright interception named in code at all: `route`, `unroute`, `unrouteAll`, `fulfill`,
 *   `routeFromHAR`, `routeWebSocket` as identifiers, so an alias (`const r = page.route`), a
 *   destructuring (`const { route } = page`), a `.bind`, or `.route` and `(` split across lines are
 *   caught as well as `page.route(...)`;
 * - the same names as bracket access (`page['route']`), read from the source with strings kept;
 * - in a spec: a script injected into the page (`addInitScript`), which could replace `fetch` in the
 *   browser, and an assignment to `fetch` (`fetch = ...`, `window.fetch`, `globalThis.fetch`,
 *   `self.fetch`); the harness modules are scanned for the interception names and bracket forms only,
 *   because `harness/idp.ts` legitimately injects the identity-provider SDK stand-in
 *   (`addInitScript`, FIX-HO-021), and `harness/card-fields.ts` the stand-in for the payment provider's card
 *   form (FIX-VS-007 Part 2a); neither answers an API request;
 * - in a spec only: the mocked-answer helpers of `harness/contract-mocks.ts` and that module.
 *
 * Comments and string contents are not code, so a header that names the rule does not trip it.
 * Known limits (stated, not caught): a name built at run time (`page['ro' + 'ute']`, `Reflect.get`),
 * a mock served by a separate process the spec starts, `eval`, and modules outside `tests/e2e/src`.
 * Regular-expression literals are read as code, so a spec writes URL patterns that contain an
 * interception name (`/en-route$/`) as strings (`new RegExp('/en-route$')`).
 * A review keeps those out. It runs under `pnpm test` through `workspace:test`.
 */
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = 'tests/e2e/src';
const SPECS = `${SRC}/specs`;
const EXIT_SPEC = /^vs-.*\.spec\.ts$/;
const NAMES = 'route|unroute|unrouteAll|fulfill|routeFromHAR|routeWebSocket|addInitScript';

/** Interception, in code (comments removed, string contents emptied): specs and the harness they reach. */
const INTERCEPTION = Object.freeze([
  { rule: 'route', pattern: /\broute\b/ },
  { rule: 'unroute', pattern: /\bunroute(?:All)?\b/ },
  { rule: 'fulfill', pattern: /\bfulfill\b/ },
  { rule: 'routeFromHAR', pattern: /\brouteFromHAR\b/ },
  { rule: 'routeWebSocket', pattern: /\brouteWebSocket\b/ },
]);
/** Ways a spec itself could replace the browser's or Node's `fetch` (specs only, see the header). */
const REPLACEMENT = Object.freeze([
  { rule: 'addInitScript', pattern: /\baddInitScript\b/ },
  { rule: 'fetch-assignment', pattern: /(?:^|[^.\w])fetch\s*=(?![=>])/ },
  { rule: 'fetch-assignment', pattern: /\b(?:window|globalThis|self)\s*(?:\.\s*fetch\b|\[)/ },
]);
/** Bracket access to an interception name, in the source with comments removed and strings kept. */
const BRACKET = new RegExp(String.raw`\[\s*(['"\x60])(?:${NAMES})\1\s*\]`);
/** The mocked-answer helpers: forbidden in an exit spec (the harness module itself defines them). */
const MOCK_HELPERS = Object.freeze([
  { rule: 'checkMockedAnswer', pattern: /\bcheckMockedAnswer\b/ },
  { rule: 'servesMalformedOnPurpose', pattern: /\bservesMalformedOnPurpose\b/ },
]);
const MOCK_MODULE = /['"][^'"]*contract-mocks(?:\.js)?['"]/;

/**
 * The source with comments removed and, unless `keepStrings`, every string or template literal
 * emptied (quotes kept). Line breaks are kept everywhere so line numbers stay true. A template
 * literal's `${...}` is code and is kept.
 */
export function codeOnly(source, keepStrings = false) {
  let out = '';
  let i = 0;
  const stack = []; // open template literals awaiting their closing back-tick after `${...}`
  let depth = 0; // brace depth inside the innermost `${`
  const skip = (from, to) => {
    const text = source.slice(from, to);
    out += keepStrings ? text : text.replace(/[^\n]/g, '');
  };
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (c === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      const found = source.indexOf('*/', i + 2);
      const end = found < 0 ? source.length : found + 2;
      out += ` ${source.slice(i, end).replace(/[^\n]/g, '')}`;
      i = end;
      continue;
    }
    if (c === "'" || c === '"') {
      out += c;
      const start = i + 1;
      i = start;
      while (i < source.length && source[i] !== c && source[i] !== '\n') {
        i += source[i] === '\\' ? 2 : 1;
      }
      skip(start, i);
      out += c;
      i += 1;
      continue;
    }
    if (c === '`' || (c === '}' && stack.length > 0 && depth === 0)) {
      // a template literal starts, or resumes after its `${...}`
      if (c === '}') depth = stack.pop();
      out += c;
      i += 1;
      const start = i;
      let opened = false;
      while (i < source.length && source[i] !== '`') {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === '$' && source[i + 1] === '{') {
          skip(start, i);
          stack.push(depth);
          depth = 0;
          i += 2;
          out += '${';
          opened = true;
          break;
        }
        i += 1;
      }
      if (opened) continue;
      skip(start, i);
      if (source[i] === '`') {
        out += '`';
        i += 1;
      }
      continue;
    }
    if (c === '{' && stack.length > 0) depth += 1;
    if (c === '}' && stack.length > 0) depth -= 1;
    out += c;
    i += 1;
  }
  return out;
}

/** The `tests/e2e/src` modules a source imports or re-exports, as absolute `.ts` paths. */
function localImports(file, source) {
  const found = [];
  const specifier = /(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"]+)\1/g;
  for (const match of codeOnly(source, true).matchAll(specifier)) {
    const target = resolve(dirname(file), match[2].replace(/\.js$/, '.ts'));
    if (existsSync(target)) found.push(target);
  }
  return found;
}

function scan(base, file, rules, found) {
  const rel = relative(base, file).split('\\').join('/');
  const source = readFileSync(file, 'utf8');
  const code = codeOnly(source).split('\n');
  const kept = codeOnly(source, true).split('\n');
  for (const [index, line] of code.entries()) {
    const seen = new Set();
    for (const { rule, pattern } of rules) {
      if (!seen.has(rule) && pattern.test(line)) {
        seen.add(rule);
        found.push({ file: rel, rule, line: index + 1 });
      }
    }
    if (BRACKET.test(kept[index] ?? '')) {
      found.push({ file: rel, rule: 'bracket', line: index + 1 });
    }
  }
  return source;
}

/** Every rule an exit-journey spec, or a harness module it reaches, breaks: `[{ file, rule, line }]`. */
export function exitSpecViolations(base) {
  const dir = join(base, SPECS);
  const found = [];
  const modules = new Set();
  const queue = [];
  for (const name of readdirSync(dir)
    .filter((n) => EXIT_SPEC.test(n))
    .sort()) {
    const file = join(dir, name);
    const source = scan(base, file, [...INTERCEPTION, ...REPLACEMENT, ...MOCK_HELPERS], found);
    const kept = codeOnly(source, true).split('\n');
    for (const [index, line] of kept.entries()) {
      if (/^\s*(?:import|export)\b/.test(line) && MOCK_MODULE.test(line)) {
        found.push({ file: `${SPECS}/${name}`, rule: 'contract-mocks', line: index + 1 });
      }
    }
    queue.push(...localImports(file, source));
  }
  const srcRoot = join(base, SRC);
  while (queue.length > 0) {
    const file = queue.shift();
    if (modules.has(file) || !file.startsWith(srcRoot)) continue;
    modules.add(file);
    const source = scan(base, file, INTERCEPTION, found);
    queue.push(...localImports(file, source));
  }
  return found.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

describe('exit-journey browser specs never mock the API (FIX-VS-004 Part 2a, round 20 D-12)', () => {
  test('the exit-journey specs exist, FIX-VS-004, FIX-VS-005/006, FIX-VS-008, FIX-VS-009 and FIX-VS-010 Part 2a among them', () => {
    const names = readdirSync(join(root, SPECS)).filter((n) => EXIT_SPEC.test(n));
    assert.ok(names.includes('vs-004-book-match-dispatch.spec.ts'), names.join(', '));
    assert.ok(names.includes('vs-005-006-service-execution.spec.ts'), names.join(', '));
    assert.ok(names.includes('vs-008-twin-learning.spec.ts'), names.join(', '));
    assert.ok(names.includes('vs-009-operations-exceptions.spec.ts'), names.join(', '));
    assert.ok(names.includes('vs-010-notifications.spec.ts'), names.join(', '));
    assert.ok(names.length >= 5, names.join(', '));
  });

  test('no vs-* spec, and no harness module one reaches, intercepts, fulfils or stubs a request', () => {
    assert.deepEqual(exitSpecViolations(root), []);
  });

  describe('the scan', () => {
    const withFiles = (files, check) => {
      const base = mkdtempSync(join(tmpdir(), 'exit-journey-scan-'));
      try {
        for (const [path, text] of Object.entries(files)) {
          mkdirSync(dirname(join(base, path)), { recursive: true });
          writeFileSync(join(base, path), text);
        }
        check(
          exitSpecViolations(base).map((v) => `${v.file.split('/').at(-1)}:${v.line}:${v.rule}`),
        );
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    };
    const spec = (lines) => ({ [`${SPECS}/vs-901.spec.ts`]: lines.join('\n') });

    test('ignores comments, strings and words that only contain a name', () => {
      withFiles(
        spec([
          '/** No page.route( and no route.fulfill( here: a comment.',
          ' * page.addInitScript(x) too */',
          "// page.route('x') in a line comment",
          "const words = 'page.route( and .fulfill( in a string';",
          'const url = `${origin}/offers/${"route.fulfill("}`;',
          "await page.goto('http://127.0.0.1/route');",
          'const routed_to = data.routed_to; const myfetch = 1; await fetch(url);',
          'if (a.fetch == b) {}',
        ]),
        (rules) => assert.deepEqual(rules, []),
      );
    });

    test('a non-exit spec may mock', () => {
      withFiles(
        { [`${SPECS}/ho-900.spec.ts`]: "await page.route('**', (r) => r.fulfill({}));\n" },
        (rules) => assert.deepEqual(rules, []),
      );
    });

    for (const [form, line, rules] of [
      [
        'a direct call',
        "await page.route('**/api/**', (r) => r.fulfill({ status: 200 }));",
        ['route', 'fulfill'],
      ],
      ['a context route', 'await context.route(/x/, handler);', ['route']],
      ['an alias', 'const intercept = page.route;', ['route']],
      ['a destructuring', 'const { route: r } = page;', ['route']],
      ['a bind', 'const r = page.route.bind(page);', ['route']],
      ['unroute', 'await page.unrouteAll();', ['unroute']],
      ['a HAR replay', "await page.routeFromHAR('a.har');", ['routeFromHAR']],
      ['a WebSocket route', "await page.routeWebSocket('ws://x', () => {});", ['routeWebSocket']],
      ['an init script', 'await page.addInitScript(() => {});', ['addInitScript']],
      ['a fetch assignment', 'fetch = fake;', ['fetch-assignment']],
      ['window.fetch', 'window.fetch = fake;', ['fetch-assignment']],
      ['globalThis.fetch', 'globalThis.fetch = fake;', ['fetch-assignment']],
      ['a template expression', 'const t = `${await page.route("y", h)}`;', ['route']],
      ['a mocked-answer helper', 'await checkMockedAnswer(x);', ['checkMockedAnswer']],
    ]) {
      test(`catches ${form}`, () => {
        withFiles(spec(['const a = 1;', line]), (found) =>
          assert.deepEqual(
            found,
            rules.map((rule) => `vs-901.spec.ts:2:${rule}`),
          ),
        );
      });
    }

    test('catches bracket access and a call split across lines', () => {
      withFiles(
        spec([
          "await page['route']('**', h);",
          'await page',
          '  .route',
          "  ('**', h);",
          'await page[`fulfill`]();',
        ]),
        (found) =>
          assert.deepEqual(found, [
            'vs-901.spec.ts:1:bracket',
            'vs-901.spec.ts:3:route',
            'vs-901.spec.ts:5:bracket',
          ]),
      );
    });

    test('catches an import of the mocked-answer module', () => {
      withFiles(spec(["import { x } from '../harness/contract-mocks.js';"]), (found) =>
        assert.deepEqual(found, ['vs-901.spec.ts:1:contract-mocks']),
      );
    });

    test('follows the harness a spec imports, through re-exports, and scans it for interception', () => {
      withFiles(
        {
          [`${SPECS}/vs-901.spec.ts`]: "import { signIn } from '../harness/index.js';\n",
          [`${SRC}/harness/index.ts`]:
            "export { signIn } from './sign-in.js';\nexport { sdk } from './idp.js';\n",
          [`${SRC}/harness/sign-in.ts`]: [
            'export async function signIn(page) {',
            "  await page.route('**/api/v1/me', (r) => r.fulfill({}));",
            '}',
          ].join('\n'),
          [`${SRC}/harness/unused.ts`]: "await page.route('**', h);\n",
          [`${SRC}/harness/idp.ts`]: 'await page.addInitScript(() => {});\n',
        },
        (found) => assert.deepEqual(found, ['sign-in.ts:2:route', 'sign-in.ts:2:fulfill']),
      );
    });
  });
});
