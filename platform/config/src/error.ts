/**
 * Stable configuration failure codes and the error that carries every finding at once
 * (FIX-PLAT-001). A finding names the section, the key, the owning requirement and the accepted
 * shape. It never contains a configuration value, secret or not (Architecture Constitution section
 * 20.7; Initial Deployment Specification section 46).
 */
export const CONFIG_CODES = Object.freeze([
  /** A required key is absent or empty. */
  'CONFIG_MISSING',
  /** A present value does not have the declared shape. */
  'CONFIG_INVALID',
  /** Two sections declare the same key. */
  'CONFIG_DUPLICATE_KEY',
  /** Two sections carry the same name. */
  'CONFIG_DUPLICATE_SECTION',
  /** A public section declares a key without the public prefix. */
  'CONFIG_PUBLIC_KEY_PREFIX',
  /** A public section declares a secret field. */
  'CONFIG_PUBLIC_SECRET',
  /** A server section declares a key with the public prefix. */
  'CONFIG_SERVER_KEY_PUBLIC',
] as const);

export type ConfigCode = (typeof CONFIG_CODES)[number];

export interface ConfigFinding {
  readonly code: ConfigCode;
  /** The section the key belongs to, or the section being defined. */
  readonly section: string;
  /** The environment key; `*` for a finding about the section itself. */
  readonly key: string;
  /** What is wrong and what was expected. Never a value. */
  readonly message: string;
  /** Requirement ID that owns the field, when declared. */
  readonly owner: string | undefined;
}

/** `CODE [section.key]: message (owner FIX-XXX-nnn)`. */
export function formatFinding(finding: ConfigFinding): string {
  const owner = finding.owner === undefined ? '' : ` (owner ${finding.owner})`;
  return `${finding.code} [${finding.section}.${finding.key}]: ${finding.message}${owner}`;
}

function formatFindings(findings: readonly ConfigFinding[]): string {
  const noun = findings.length === 1 ? 'finding' : 'findings';
  return [
    `configuration invalid (${String(findings.length)} ${noun})`,
    ...findings.map((finding) => `  ${formatFinding(finding)}`),
  ].join('\n');
}

/**
 * Thrown by section definition and by every loader. Carries all findings of one run so an
 * operator sees every missing or malformed key at once, not just the first.
 */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';
  readonly findings: readonly ConfigFinding[];

  constructor(findings: readonly ConfigFinding[]) {
    super(formatFindings(findings));
    this.findings = Object.freeze(findings.map((finding) => Object.freeze({ ...finding })));
  }
}
