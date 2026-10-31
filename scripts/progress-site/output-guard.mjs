/**
 * Fail-closed input and output guard for the progress site (governance tooling, see README.md).
 *
 * The generated site will sit behind Cloudflare Access, but the repository assumes the output
 * could be exposed by mistake. The guard therefore refuses to build when the report or the
 * generated files contain anything that looks like a credential or a personal identifier, when
 * the HTML would load or run anything beyond the local stylesheet, when a link points anywhere
 * but the page itself or the Fixora repository, or when the security headers file lost a
 * required header. The same HTML rules gate the live-activity fragment the Worker injects at
 * request time (`guardHtmlFragment`). Matched values are never echoed into messages.
 */
import { isRepositoryUrl } from './repository.mjs';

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
  { name: 'protocol-relative URL', pattern: /(?:href|src)\s*=\s*["']\/\//i },
  { name: 'meta refresh', pattern: /http-equiv\s*=\s*["']refresh/i },
  { name: 'HTML comment', pattern: /<!--/ },
  { name: 'numeric character reference', pattern: /&#/ },
];

/** Elements that belong to a whole document and never to an injected fragment. */
const FRAGMENT_REJECTIONS = [
  { name: 'document-level element', pattern: /<(?:html|head|body|link|meta|title)\b/i },
];

const CSS_REJECTIONS = [
  { name: '@import rule', pattern: /@import\b/i },
  { name: 'url() reference', pattern: /\burl\(/i },
  { name: 'absolute http(s) URL', pattern: /https?:\/\//i },
  { name: 'HTML comment', pattern: /<!--/ },
];

const ABSOLUTE_URL = /https?:\/\/[^\s"'<>)]*/gi;
const REFERENCE_ATTRIBUTE = /\s(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
/** A fragment of the page, a path on the site, or a path relative to the page. */
const LOCAL_REFERENCE = /^(?:#|\/(?!\/)|\.\/)/;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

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

/**
 * Messages for one HTML document or fragment. Absolute URLs are allowed only into the Fixora
 * repository; `href` and `src` may otherwise point only at the page or the site itself.
 */
function htmlMessages(name, content, { fragment }) {
  const messages = [];
  for (const { name: what, pattern } of SECRET_PATTERNS) {
    if (pattern.test(content)) messages.push(`${name} contains a ${what}`);
  }
  for (const { name: what, pattern } of HTML_REJECTIONS) {
    if (pattern.test(content)) messages.push(`${name} contains a ${what}`);
  }
  for (const found of content.match(ABSOLUTE_URL) ?? []) {
    if (!isRepositoryUrl(found.replace(TRAILING_PUNCTUATION, ''))) {
      messages.push(`${name} contains an absolute URL outside the repository`);
      break;
    }
  }
  for (const match of content.matchAll(REFERENCE_ATTRIBUTE)) {
    const value = match[1] ?? match[2] ?? match[3] ?? '';
    if (!LOCAL_REFERENCE.test(value) && !isRepositoryUrl(value)) {
      messages.push(`${name} references a location outside the page and the repository`);
      break;
    }
  }
  if (fragment) {
    for (const { name: what, pattern } of FRAGMENT_REJECTIONS) {
      if (pattern.test(content)) messages.push(`${name} contains a ${what}`);
    }
  } else {
    for (const tag of content.match(/<link\b[^>]*>/gi) ?? []) {
      if (!ALLOWED_LINK_TAGS.includes(tag)) {
        messages.push(`${name} references an unexpected resource: ${tag}`);
      }
    }
  }
  return messages;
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
    if (name.endsWith('.html')) {
      htmlMessages(name, content, { fragment: false }).forEach(fail);
      continue;
    }
    for (const { name: what, pattern } of SECRET_PATTERNS) {
      if (pattern.test(content)) fail(`${name} contains a ${what}`);
    }
    if (name.endsWith('.css')) {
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

/**
 * Checks an HTML fragment the Worker is about to inject into the page: the same credential,
 * element, handler and link rules as the built page, plus a ban on document-level elements.
 */
export function guardHtmlFragment(html) {
  return htmlMessages('live fragment', String(html), { fragment: true }).map((message) => ({
    code: OUTPUT_UNSAFE,
    message,
  }));
}
