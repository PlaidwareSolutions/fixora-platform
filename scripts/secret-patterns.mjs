/**
 * Governed secret-leakage patterns and environment-template rules (FIX-SEC-001), shared by the
 * tracked-file scanner (`scan-secrets.mjs`) and the browser-bundle inspection
 * (`check-browser-bundles.mjs`). Dependency-free, like every script in this directory.
 *
 * The set is deliberately representative, not exhaustive: it names the credential shapes the
 * Initial Deployment Specification section 29 and the Deployment Manifest section 10 describe,
 * in the forms that can be recognised mechanically. A clean scan supports exactly one claim: no
 * tracked material matches these governed patterns. It never means "there is no secret".
 *
 * Every pattern is written so that its own source text does not match it, and no file in this
 * repository may contain a literal that matches one: test fixtures assemble such values at
 * runtime, in parts (see `secret-patterns.test.mjs`). There is no allowlist and no content-based
 * exemption; a value that looks like a credential is reported wherever it is.
 */

/** Stable finding codes of the tracked-file scanner. */
export const SECRET_CODES = Object.freeze([
  /** A tracked file is `.env` or `.env.<suffix>` other than `.env.example`. */
  'SECRET_ENV_FILE_TRACKED',
  /** A tracked private-key or certificate-store file (`.pem`, `.key`, `.p12`, `.pfx`). */
  'SECRET_KEY_FILE_TRACKED',
  /** An environment template line that is not a comment, blank, or an empty assignment. */
  'SECRET_TEMPLATE_VALUE',
  /** An environment template names a build-time substituted (`NEXT_PUBLIC_`) key. */
  'SECRET_TEMPLATE_BUILD_TIME_KEY',
  /** A private-key block header. */
  'SECRET_PRIVATE_KEY_BLOCK',
  /** A connection URL whose authority carries a user name and a password. */
  'SECRET_CREDENTIAL_URL',
  /** A provider access token or API key in a recognisable format. */
  'SECRET_PROVIDER_TOKEN',
  /** git, the index or a tracked file could not be read; the scan did not see everything. */
  'SECRET_SCAN_FAILED',
]);

/** The committed template name; the only `.env*` file that may be tracked (Workspace Specification section 8). */
export const TEMPLATE_BASENAME = '.env.example';

/** Extensions of key material that `.gitignore` already excludes; tracked anyway is a finding. */
export const KEY_FILE_EXTENSIONS = Object.freeze(['.pem', '.key', '.p12', '.pfx']);

/** The only prefix that may reach a browser (Deployment Manifest section 9; FIX-PLAT-001). */
export const PUBLIC_PREFIX = 'PUBLIC_';

/** The Next.js build-time substitution prefix that web clients must not rely on (FIX-PLAT-001 S-1). */
export const BUILD_TIME_PREFIX = 'NEXT_PUBLIC_';

/** An environment key as the templates and `@fixora/platform-config` spell it. */
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A template line that assigns nothing: `KEY=` with no value at all. */
const EMPTY_ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=$/;

/** A template line that assigns anything, used to list the keys a template names. */
const ANY_ASSIGNMENT = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/;

/**
 * The RFC 3986 `userinfo` character set: unreserved, percent-encoded and sub-delimiters. A URL
 * whose user-info part uses other characters (a space, a brace, an angle bracket) is not a
 * connection URL a driver would accept, so it is not a credential.
 */
const USERINFO = "[A-Za-z0-9\\-._~%!$&'()*+,;=]+";

/**
 * Content patterns, applied line by line to every tracked text file and to every browser build
 * artifact. `name` is the only thing a finding says about the match.
 */
export const CONTENT_PATTERNS = Object.freeze(
  [
    {
      code: 'SECRET_PRIVATE_KEY_BLOCK',
      name: 'private key block',
      pattern: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/,
    },
    {
      code: 'SECRET_CREDENTIAL_URL',
      name: 'connection URL with user name and password',
      pattern: new RegExp(
        `\\b(?:postgres|postgresql|redis|rediss|mysql|mongodb|mongodb\\+srv|amqp|amqps)[:][/]{2}${USERINFO}:${USERINFO}@`,
        'i',
      ),
    },
    {
      code: 'SECRET_PROVIDER_TOKEN',
      name: 'AWS access key identifier',
      pattern: /\bAKIA[0-9A-Z]{16}\b/,
    },
    {
      code: 'SECRET_PROVIDER_TOKEN',
      name: 'GitHub token',
      pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/,
    },
    {
      code: 'SECRET_PROVIDER_TOKEN',
      name: 'payment provider secret key',
      pattern: /\b[sr]k_(?:live|test)_[0-9A-Za-z]{16,}\b/,
    },
    {
      code: 'SECRET_PROVIDER_TOKEN',
      name: 'Slack token',
      pattern: /\bxox[abprs]-[0-9A-Za-z-]{10,}/,
    },
    { code: 'SECRET_PROVIDER_TOKEN', name: 'Google API key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
    {
      code: 'SECRET_PROVIDER_TOKEN',
      name: 'SendGrid API key',
      pattern: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/,
    },
    {
      code: 'SECRET_PROVIDER_TOKEN',
      name: 'Anthropic API key',
      pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/,
    },
    {
      // FIX-DEP-004 D14: Cloudflare's prefixed API tokens, user-owned (`cfut_`) and account-owned
      // (`cfat_`). Older unprefixed 40-character tokens have no recognisable shape; the output guard
      // of `scripts/cloudflare/apply.mjs` and review cover them.
      code: 'SECRET_PROVIDER_TOKEN',
      name: 'Cloudflare API token',
      pattern: /\bcf(?:ut|at)_[A-Za-z0-9_-]{30,}/,
    },
    {
      code: 'SECRET_PROVIDER_TOKEN',
      name: 'JSON web token',
      pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
    },
    {
      code: 'SECRET_PROVIDER_TOKEN',
      name: 'npm registry auth token',
      pattern: /_authToken[=]/,
    },
  ].map(Object.freeze),
);

function basenameOf(path) {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? path : path.slice(slash + 1);
}

/** True for `.env` and `.env.<suffix>`, except the committed template. */
export function isTrackedEnvFile(path) {
  const base = basenameOf(path);
  return base !== TEMPLATE_BASENAME && (base === '.env' || base.startsWith('.env.'));
}

/** True for a private-key or certificate-store file by extension. */
export function isKeyFile(path) {
  const base = basenameOf(path).toLowerCase();
  return KEY_FILE_EXTENSIONS.some((extension) => base.endsWith(extension));
}

/** True for a committed environment template. */
export function isTemplateFile(path) {
  return basenameOf(path) === TEMPLATE_BASENAME;
}

/**
 * The finding a template line produces, or `null` when the line is a comment, blank, or an empty
 * assignment of a key that is not build-time substituted. A template carries names and comments
 * only (FIX-PLAT-001 guardrail G8); anything else is a value and is reported without being read.
 */
export function templateLineFinding(line) {
  const trimmed = line.trim();
  if (trimmed === '' || trimmed.startsWith('#')) return null;
  const match = EMPTY_ASSIGNMENT.exec(trimmed);
  if (match === null) {
    return {
      code: 'SECRET_TEMPLATE_VALUE',
      name: 'template line that is not a comment or an empty assignment',
    };
  }
  if (match[1].startsWith(BUILD_TIME_PREFIX)) {
    return {
      code: 'SECRET_TEMPLATE_BUILD_TIME_KEY',
      name: 'build-time substituted key in a template',
    };
  }
  return null;
}

/** The keys a template names, in order, whatever their lines assign. */
export function templateKeys(text) {
  const keys = [];
  for (const line of text.split(/\r?\n/)) {
    const match = ANY_ASSIGNMENT.exec(line);
    if (match !== null && ENV_KEY.test(match[1])) keys.push(match[1]);
  }
  return keys;
}

/** Every content pattern one line matches; the match itself is never returned. */
export function contentFindings(line) {
  const findings = [];
  for (const { code, name, pattern } of CONTENT_PATTERNS) {
    if (pattern.test(line)) findings.push({ code, name });
  }
  return findings;
}

/** True when the first bytes carry a NUL, the conventional sign of binary content. */
export function looksBinary(buffer) {
  const limit = Math.min(buffer.length, 8000);
  for (let index = 0; index < limit; index += 1) {
    if (buffer[index] === 0) return true;
  }
  return false;
}
