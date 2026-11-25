/**
 * FIX-VS-004 Part 2a (founder round 20, D-12, lead-adopted; requirement rule "No mocked server on the
 * exit journey"): a browser spec of an exit journey, `tests/e2e/src/specs/vs-*.spec.ts`, never mocks
 * or stubs the API origin. This scan fails when such a spec intercepts a request (`page.route`,
 * `context.route`, `route.fulfill`, a HAR replay, a WebSocket route) or imports the mocked-answer
 * helpers of `harness/contract-mocks.ts`. Comments and string contents are not code, so a header that
 * names the rule does not trip it. It runs under `pnpm test` through `workspace:test`.
 */
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SPECS = 'tests/e2e/src/specs';
const EXIT_SPEC = /^vs-.*\.spec\.ts$/;

/** What intercepting or stubbing the API looks like in Playwright code. */
const FORBIDDEN = Object.freeze([
  { rule: 'route', pattern: /\.\s*route\s*\(/ },
  { rule: 'unroute', pattern: /\.\s*unroute(?:All)?\s*\(/ },
  { rule: 'fulfill', pattern: /\.\s*fulfill\s*\(/ },
  { rule: 'routeFromHAR', pattern: /\brouteFromHAR\b/ },
  { rule: 'routeWebSocket', pattern: /\brouteWebSocket\b/ },
  { rule: 'checkMockedAnswer', pattern: /\bcheckMockedAnswer\b/ },
  { rule: 'servesMalformedOnPurpose', pattern: /\bservesMalformedOnPurpose\b/ },
]);

/** The harness module of mocked answers (FIX-FUL-007 review m4), for the specs that may mock. */
const MOCK_MODULE = /['"][^'"]*contract-mocks(?:\.js)?['"]/;

/**
 * The source with comments removed and every string or template literal emptied (their quotes kept),
 * so only code is scanned. A template literal's `${...}` is code and is kept.
 */
export function codeOnly(source) {
  let out = '';
  let i = 0;
  const stack = []; // open template literals awaiting their closing back-tick after `${...}`
  let depth = 0; // brace depth inside the innermost `${`
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (c === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end < 0 ? source.length : end + 2;
      out += ' ';
      continue;
    }
    if (c === "'" || c === '"') {
      out += c;
      i += 1;
      while (i < source.length && source[i] !== c && source[i] !== '\n') {
        i += source[i] === '\\' ? 2 : 1;
      }
      out += c;
      i += 1;
      continue;
    }
    if (c === '`' || (c === '}' && stack.length > 0 && depth === 0)) {
      // a template literal starts, or resumes after its `${...}`
      if (c === '}') stack.pop();
      out += '`';
      i += 1;
      while (i < source.length && source[i] !== '`') {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === '$' && source[i + 1] === '{') {
          stack.push(depth);
          depth = 0;
          i += 2;
          out += '${';
          break;
        }
        i += 1;
      }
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

/** Every rule an exit-journey spec breaks: `[{ file, rule, line }]`, repository-relative. */
export function exitSpecViolations(base) {
  const dir = join(base, SPECS);
  const found = [];
  for (const name of readdirSync(dir)
    .filter((n) => EXIT_SPEC.test(n))
    .sort()) {
    const source = readFileSync(join(dir, name), 'utf8');
    const lines = codeOnly(source).split('\n');
    const raw = source.split('\n');
    for (const [index, line] of lines.entries()) {
      for (const { rule, pattern } of FORBIDDEN) {
        if (pattern.test(line)) found.push({ file: `${SPECS}/${name}`, rule, line: index + 1 });
      }
      // an import of the mocked-answer harness: the module name is a string, so read the raw line
      if (/^\s*(?:import|export)\b/.test(line) && MOCK_MODULE.test(raw[index] ?? '')) {
        found.push({ file: `${SPECS}/${name}`, rule: 'contract-mocks', line: index + 1 });
      }
    }
  }
  return found;
}

describe('exit-journey browser specs never mock the API (FIX-VS-004 Part 2a, round 20 D-12)', () => {
  test('the exit-journey specs exist, FIX-VS-004 Part 2a among them', () => {
    const names = readdirSync(join(root, SPECS)).filter((n) => EXIT_SPEC.test(n));
    assert.ok(names.includes('vs-004-book-match-dispatch.spec.ts'), names.join(', '));
    assert.ok(names.length >= 3, names.join(', '));
  });

  test('no vs-* spec intercepts, fulfils or stubs a request', () => {
    assert.deepEqual(exitSpecViolations(root), []);
  });

  test('the scan catches each way of mocking, and ignores comments and strings', () => {
    const base = mkdtempSync(join(tmpdir(), 'exit-journey-scan-'));
    try {
      mkdirSync(join(base, SPECS), { recursive: true });
      const write = (name, text) => writeFileSync(join(base, SPECS, name), text);
      write(
        'vs-900-clean.spec.ts',
        [
          '/** No page.route( and no route.fulfill( here: a comment. */',
          "// page.route('x') in a line comment",
          "const words = 'page.route( and .fulfill( in a string';",
          'const url = `${origin}/offers/${"route.fulfill("}`;',
          "await page.goto('http://127.0.0.1/route');",
        ].join('\n'),
      );
      write('ho-900-mocked.spec.ts', "await page.route('**', (r) => r.fulfill({}));\n");
      write(
        'vs-901-mocked.spec.ts',
        [
          "await page.route('**/api/**', (r) => r.fulfill({ status: 200 }));",
          'await context.route(/x/, handler);',
          "await page.routeFromHAR('a.har');",
          "await page.routeWebSocket('ws://x', () => {});",
          "import { checkMockedAnswer } from '../harness/contract-mocks.js';",
          'const t = `${await page.route("y", h)}`;',
        ].join('\n'),
      );
      const rules = exitSpecViolations(base).map((v) => `${v.file.split('/').at(-1)}:${v.rule}`);
      assert.deepEqual(rules, [
        'vs-901-mocked.spec.ts:route',
        'vs-901-mocked.spec.ts:fulfill',
        'vs-901-mocked.spec.ts:route',
        'vs-901-mocked.spec.ts:routeFromHAR',
        'vs-901-mocked.spec.ts:routeWebSocket',
        'vs-901-mocked.spec.ts:checkMockedAnswer',
        'vs-901-mocked.spec.ts:contract-mocks',
        'vs-901-mocked.spec.ts:route',
      ]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
