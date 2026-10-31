/**
 * Tests for the fail-closed guard: credential and identity shapes are rejected in the source and
 * the output, external or executable content is rejected in the HTML and CSS, the security
 * headers file must keep its headers, and matched values never leak into messages.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ALLOWED_LINK_TAGS,
  EXPECTED_OUTPUT_FILES,
  OUTPUT_UNSAFE,
  REQUIRED_RESPONSE_HEADERS,
  SECRET_PATTERNS,
  SOURCE_UNSAFE,
  guardHtmlFragment,
  guardOutput,
  guardSource,
} from './output-guard.mjs';
import { REPOSITORY_URL } from './repository.mjs';

/** Credential-shaped samples are assembled at runtime so no literal in this file matches a governed secret pattern (FIX-SEC-001). */
const assemble = (...parts) => parts.join('');

const SAMPLES = [
  ['email address', 'contact founder.person@example.test today'],
  ['private key block', assemble('-----BEGIN RSA ', 'PRIVATE KEY-----')],
  ['Cloudflare credential or account identifier', 'CLOUDFLARE_API_TOKEN=abc'],
  ['Cloudflare credential or account identifier', 'account_id: 0123456789abcdef'],
  ['GitHub token', assemble('ghp_', 'abcdefghijklmnopqrstuvwxyz0123456789')],
  ['AWS access key', assemble('AKIA', 'ABCDEFGHIJKLMNOP')],
  ['payment provider key', assemble('sk_live_', 'abcdefghijklmnop')],
  ['Slack token', assemble('xoxb-', '1234567890-abcdefghij')],
  [
    'JSON web token',
    ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'abcdefghijklmnopqrstuvwxyz'].join('.'),
  ],
  ['bearer token', 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz'],
  ['credential assignment', 'password = hunter2hunter2'],
  ['long hexadecimal secret', 'a'.repeat(64)],
];

const clean = {
  'index.html': `<!doctype html>\n<html><head>${ALLOWED_LINK_TAGS[0]}</head><body><p>Fixora 3 / 41 e94903f686dd6dc9573a2e4395ebeb7207bf03ee</p></body></html>`,
  'site.css': 'body { color: #000; }',
  '404.html': `<!doctype html>\n<html><head>${ALLOWED_LINK_TAGS[1]}</head><body><p>Not found</p></body></html>`,
  _headers: `/*\n${REQUIRED_RESPONSE_HEADERS.map((header) => `  ${header}: x`).join('\n')}\n`,
};

describe('guardSource', () => {
  test('flags every credential and identity shape with its line, without echoing the value', () => {
    for (const [name, sample] of SAMPLES) {
      const findings = guardSource(`safe line\n${sample}\n`);
      assert.ok(findings.length >= 1, name);
      assert.equal(findings[0].code, SOURCE_UNSAFE);
      assert.equal(findings[0].line, 2, name);
      assert.ok(findings[0].message.includes(name), `${name}: ${findings[0].message}`);
      const secret = sample.split(/[\s=:]+/).at(-1);
      assert.ok(!findings[0].message.includes(secret), `${name} leaked into the message`);
    }
    assert.equal(new Set(SAMPLES.map(([name]) => name)).size, SECRET_PATTERNS.length);
  });

  test('accepts report-like text, git SHAs, requirement ids and code spans', () => {
    const text = [
      'As of `main` commit `e94903f686dd6dc9573a2e4395ebeb7207bf03ee`',
      'Cloudflare provides DNS, TLS and Cloudflare Access; Railway and Cloudflare accounts are needed',
      'Third-party providers (payments, identity, AI) sit behind adapters; token budgets are policy',
      '| FIX-REPO-002 | merged via pull request #5 on 2026-09-28 |',
      'Secret management and browser-bundle guardrails (FIX-SEC-001)',
    ].join('\n');
    assert.deepEqual(guardSource(text), []);
  });
});

describe('guardOutput', () => {
  test('accepts a clean, complete file set', () => {
    assert.deepEqual(guardOutput(clean), []);
  });

  test('requires exactly the expected file names', () => {
    const { _headers, ...missing } = clean;
    assert.ok(_headers);
    assert.ok(
      guardOutput(missing).some((finding) => /output must be exactly/.test(finding.message)),
    );
    const extra = { ...clean, 'extra.js': 'x' };
    assert.ok(guardOutput(extra).some((finding) => /output must be exactly/.test(finding.message)));
    assert.deepEqual([...EXPECTED_OUTPUT_FILES].sort(), Object.keys(clean).sort());
  });

  const htmlCases = [
    ['script element', '<script>alert(1)</script>'],
    ['frame or embed element', '<iframe src="/x"></iframe>'],
    ['form control', '<form action="/x"></form>'],
    ['external media element', '<img alt="" src="/x.png">'],
    ['style element', '<style>p{}</style>'],
    ['base element', '<base href="/">'],
    ['inline event handler', '<p onclick="x()">x</p>'],
    ['inline style attribute', '<p style="color:red">x</p>'],
    ['javascript: URL', '<a href="javascript:void(0)">x</a>'],
    ['absolute URL outside the repository', '<a href="https://example.test">x</a>'],
    ['absolute URL outside the repository', `<p>see ${REPOSITORY_URL}.evil.example/</p>`],
    ['absolute URL outside the repository', `<p>see ${REPOSITORY_URL}/../other</p>`],
    ['absolute URL outside the repository', `<p>see ${REPOSITORY_URL}//double</p>`],
    [
      'absolute URL outside the repository',
      `<p>see HTTPS://github.com/PlaidwareSolutions/fixora-platform/</p>`,
    ],
    [
      'absolute URL outside the repository',
      '<p>see http://github.com/PlaidwareSolutions/fixora-platform/</p>',
    ],
    [
      'absolute URL outside the repository',
      '<p>see https://github.com/other/fixora-platform/pull/1</p>',
    ],
    ['location outside the page and the repository', '<a href="data:text/html,x">x</a>'],
    ['location outside the page and the repository', "<a href='mailto:x'>x</a>"],
    ['location outside the page and the repository', '<a href=ftp://x>x</a>'],
    ['numeric character reference', '<a href="&#106;avascript:x">x</a>'],
    ['protocol-relative URL', '<a href="//example.test">x</a>'],
    ['meta refresh', '<meta http-equiv="refresh" content="0">'],
    ['HTML comment', '<!-- progress-metrics -->'],
    ['email address', '<p>someone@example.test</p>'],
  ];
  for (const [name, fragment] of htmlCases) {
    test(`rejects HTML containing a ${name}`, () => {
      const files = {
        ...clean,
        'index.html': clean['index.html'].replace('<p>', `${fragment}<p>`),
      };
      const findings = guardOutput(files);
      assert.ok(
        findings.some(
          (finding) => finding.code === OUTPUT_UNSAFE && finding.message.includes(name),
        ),
        JSON.stringify(findings),
      );
    });
  }

  test('accepts links into the Fixora repository and local references only', () => {
    const links = [
      `<a href="${REPOSITORY_URL}" rel="noopener">repo</a>`,
      `<a href="${REPOSITORY_URL}/pull/77" rel="noopener">#77</a>`,
      `<a href="${REPOSITORY_URL}/commit/e94903f686dd6dc9573a2e4395ebeb7207bf03ee">sha</a>`,
      `<a href="${REPOSITORY_URL}/blob/main/docs/requirements/wave-0/FIX-REPO-001.md">doc</a>`,
      `<a href="${REPOSITORY_URL}/compare/e94903f686dd6dc9573a2e4395ebeb7207bf03ee...main">cmp</a>`,
      '<a href="#top">top</a>',
      '<a href="/">home</a>',
      '<a href="./site.css">css</a>',
      `<p>Read ${REPOSITORY_URL}/pull/5.</p>`,
    ];
    const files = {
      ...clean,
      'index.html': clean['index.html'].replace('<p>', `${links.join('')}<p>`),
    };
    assert.deepEqual(guardOutput(files), []);
  });

  test('rejects any link tag other than the local stylesheet', () => {
    const files = {
      ...clean,
      'index.html': clean['index.html'].replace(
        ALLOWED_LINK_TAGS[0],
        '<link rel="stylesheet" href="/other.css">',
      ),
    };
    assert.ok(guardOutput(files).some((finding) => /unexpected resource/.test(finding.message)));
  });

  const cssCases = [
    ['@import rule', "@import url('x.css');"],
    ['url() reference', 'body { background: url(x.png); }'],
    ['absolute http(s) URL', '/* https://example.test */'],
  ];
  for (const [name, css] of cssCases) {
    test(`rejects CSS containing a ${name}`, () => {
      const findings = guardOutput({ ...clean, 'site.css': css });
      assert.ok(
        findings.some((finding) => finding.message.includes(name)),
        JSON.stringify(findings),
      );
    });
  }

  test('guards a fragment with the same rules plus a ban on document-level elements', () => {
    assert.deepEqual(guardHtmlFragment(`<p><a href="${REPOSITORY_URL}/pull/1">x</a></p>`), []);
    const rejected = [
      ['script element', '<p><script>x</script></p>'],
      ['document-level element', `<p>${ALLOWED_LINK_TAGS[0]}</p>`],
      ['document-level element', '<meta name="x" content="y">'],
      ['document-level element', '<body>'],
      ['email address', '<p>someone@example.test</p>'],
      ['inline event handler', '<p onclick="x()">x</p>'],
      ['absolute URL outside the repository', '<a href="https://example.test">x</a>'],
      ['location outside the page and the repository', '<a href="data:text/html,x">x</a>'],
      ['HTML comment', '<!-- x -->'],
      ['GitHub token', ['ghp_', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('')],
    ];
    for (const [name, fragment] of rejected) {
      const findings = guardHtmlFragment(fragment);
      assert.ok(
        findings.some(
          (finding) => finding.code === OUTPUT_UNSAFE && finding.message.includes(name),
        ),
        `${name}: ${JSON.stringify(findings)}`,
      );
      assert.ok(findings.every((finding) => !finding.message.includes('ghp_')));
    }
  });

  test('requires every security header in _headers and forbids URLs there', () => {
    for (const header of REQUIRED_RESPONSE_HEADERS) {
      const without = clean._headers.replace(`  ${header}: x\n`, '');
      const findings = guardOutput({ ...clean, _headers: without });
      assert.ok(
        findings.some((finding) => finding.message === `_headers lacks ${header}`),
        header,
      );
    }
    const withUrl = `${clean._headers}  Link: <https://example.test>\n`;
    assert.ok(
      guardOutput({ ...clean, _headers: withUrl }).some((finding) =>
        /absolute URL/.test(finding.message),
      ),
    );
  });
});
