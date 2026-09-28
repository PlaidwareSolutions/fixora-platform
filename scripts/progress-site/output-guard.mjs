/**
 * Fail-closed input and output guard for the progress site (governance tooling, see README.md).
 *
 * The generated site will sit behind Cloudflare Access, but the repository assumes the output
 * could be exposed by mistake. The guard therefore refuses to build when the report or the
 * generated files contain anything that looks like a credential or a personal identifier, when
 * the HTML would load or run anything beyond the local stylesheet, or when the security headers
 * file lost a required header. Matched values are never echoed into messages.
 */

export const SOURCE_UNSAFE = 'SITE_SOURCE_UNSAFE';
export const OUTPUT_UNSAFE = 'SITE_OUTPUT_UNSAFE';

/** The complete, closed set of files a build produces. */
export const EXPECTED_OUTPUT_FILES = Object.freeze([
  'index.html',
  'site.css',
  '404.html',
  '_headers',
]);

/** The only resource references a generated page may contain (plain and Prettier-formatted). */
export const ALLOWED_LINK_TAGS = Object.freeze([
  '<link rel="stylesheet" href="./site.css">',
  '<link rel="stylesheet" href="/site.css">',
  '<link rel="stylesheet" href="./site.css" />',
  '<link rel="stylesheet" href="/site.css" />',
]);

/** Header names `_headers` must set for every path. */
export const REQUIRED_RESPONSE_HEADERS = Object.freeze([
  'Content-Security-Policy',
  'X-Content-Type-Options',
  'X-Frame-Options',
  'Referrer-Policy',
  'X-Robots-Tag',
  'Cache-Control',
]);

/** Credential and identity shapes that must never appear in the source or the output. */
export const SECRET_PATTERNS = Object.freeze(
  [
    {
      name: 'email address',
      pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/,
    },
    { name: 'private key block', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
    {
      name: 'Cloudflare credential or account identifier',
      pattern: /\b(?:CLOUDFLARE_[A-Z_]+|CF_API[A-Z_]*|account_id|api_token)\b/i,
    },
    {
      name: 'GitHub token',
      pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
    },
    { name: 'AWS access key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
    { name: 'payment provider key', pattern: /\b[sr]k_(?:live|test)_[A-Za-z0-9]{10,}\b/ },
    { name: 'Slack token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
    {
      name: 'JSON web token',
      pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
    },
    { name: 'bearer token', pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/ },
    {
      name: 'credential assignment',
      pattern: /\b(?:password|passwd|secret|token|api[_-]?key)\s*[=:]\s*["']?[^\s"']{8,}/i,
    },
    { name: 'long hexadecimal secret', pattern: /\b[0-9a-f]{64,}\b/i },
  ].map(Object.freeze),
);

const HTML_REJECTIONS = [
  { name: 'script element', pattern: /<script\b/i },
  { name: 'frame or embed element', pattern: /<(?:iframe|frame|object|embed|applet)\b/i },
  { name: 'form control', pattern: /<(?:form|input|button|select|textarea)\b/i },
  { name: 'external media element', pattern: /<(?:img|video|audio|source|track|picture)\b/i },
  { name: 'style element', pattern: /<style\b/i },
  { name: 'base element', pattern: /<base\b/i },
  { name: 'inline event handler', pattern: /\son[a-z]+\s*=/i },
  { name: 'inline style attribute', pattern: /\sstyle\s*=/i },
  { name: 'javascript: URL', pattern: /javascript:/i },
  { name: 'absolute http(s) URL', pattern: /https?:\/\//i },
  { name: 'protocol-relative URL', pattern: /(?:href|src)\s*=\s*["']\/\//i },
  { name: 'meta refresh', pattern: /http-equiv\s*=\s*["']refresh/i },
  { name: 'HTML comment', pattern: /<!--/ },
];

const CSS_REJECTIONS = [
  { name: '@import rule', pattern: /@import\b/i },
  { name: 'url() reference', pattern: /\burl\(/i },
  { name: 'absolute http(s) URL', pattern: /https?:\/\//i },
  { name: 'HTML comment', pattern: /<!--/ },
];

/** Scans the authoritative report line by line for credential and identity shapes. */
export function guardSource(text) {
  const findings = [];
  text.split('\n').forEach((line, index) => {
    for (const { name, pattern } of SECRET_PATTERNS) {
      if (pattern.test(line)) {
        findings.push({
          code: SOURCE_UNSAFE,
          message: `report contains a ${name}; the site refuses to publish it`,
          line: index + 1,
        });
      }
    }
  });
  return findings;
}

/** Checks the complete set of generated files. `files` maps output name to text content. */
export function guardOutput(files) {
  const findings = [];
  const fail = (message) => findings.push({ code: OUTPUT_UNSAFE, message });

  const names = Object.keys(files).sort();
  const expected = [...EXPECTED_OUTPUT_FILES].sort();
  if (JSON.stringify(names) !== JSON.stringify(expected)) {
    fail(`output must be exactly [${expected.join(', ')}] (found [${names.join(', ')}])`);
  }

  for (const [name, content] of Object.entries(files)) {
    for (const { name: what, pattern } of SECRET_PATTERNS) {
      if (pattern.test(content)) fail(`${name} contains a ${what}`);
    }
    if (name.endsWith('.html')) {
      for (const { name: what, pattern } of HTML_REJECTIONS) {
        if (pattern.test(content)) fail(`${name} contains a ${what}`);
      }
      for (const tag of content.match(/<link\b[^>]*>/gi) ?? []) {
        if (!ALLOWED_LINK_TAGS.includes(tag))
          fail(`${name} references an unexpected resource: ${tag}`);
      }
    } else if (name.endsWith('.css')) {
      for (const { name: what, pattern } of CSS_REJECTIONS) {
        if (pattern.test(content)) fail(`${name} contains a ${what}`);
      }
    } else if (name === '_headers') {
      for (const header of REQUIRED_RESPONSE_HEADERS) {
        if (!new RegExp(`^\\s+${header}:`, 'm').test(content)) fail(`_headers lacks ${header}`);
      }
      if (/https?:\/\//i.test(content)) fail('_headers contains an absolute URL');
    }
  }
  return findings;
}
