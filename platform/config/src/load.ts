import { ConfigError, type ConfigFinding } from './error.js';
import { SecretValue } from './secret.js';
import type { AnyField } from './section.js';
import type { ConfigKeySummary, ConfigSummary } from './summary.js';

/**
 * Where values come from: the process environment (`process.env`) in a deployable, a plain object
 * in tests. The package never reads the environment itself and never loads `.env` files.
 */
export type ConfigSource = Readonly<Record<string, string | undefined>>;

/** What the loader needs from a section, server or public. */
export interface SectionLike {
  readonly name: string;
  readonly fields: Readonly<Record<string, AnyField>>;
}

export interface LoadedSections {
  readonly values: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly summary: ConfigSummary;
}

/** An absent key and an empty string are both "missing" (environment convention). */
export function isMissing(raw: string | undefined): raw is undefined | '' {
  return raw === undefined || raw === '';
}

function definitionFindings(sections: readonly SectionLike[]): ConfigFinding[] {
  const findings: ConfigFinding[] = [];
  const names = new Set<string>();
  const owners = new Map<string, string>();
  for (const section of sections) {
    if (names.has(section.name)) {
      findings.push({
        code: 'CONFIG_DUPLICATE_SECTION',
        section: section.name,
        key: '*',
        message: 'a section with this name is already part of the configuration',
        owner: undefined,
      });
      continue;
    }
    names.add(section.name);
    for (const [key, declared] of Object.entries(section.fields)) {
      const other = owners.get(key);
      if (other === undefined) {
        owners.set(key, section.name);
      } else {
        findings.push({
          code: 'CONFIG_DUPLICATE_KEY',
          section: section.name,
          key,
          message: `key is already declared by section ${other}`,
          owner: declared.spec.owner,
        });
      }
    }
  }
  return findings;
}

function wrap(secret: boolean, value: unknown): unknown {
  return secret ? new SecretValue(value) : value;
}

/**
 * Loads sections from a source in one pass. Definition problems (duplicate names or keys) fail
 * before any value is read. Every missing or malformed key of the run is collected and thrown
 * together as one `ConfigError`. Only declared keys are read; everything else in the source is
 * ignored. The result is frozen; secrets are wrapped in `SecretValue`.
 */
export function loadSections(
  sections: readonly SectionLike[],
  source: ConfigSource,
): LoadedSections {
  const definition = definitionFindings(sections);
  if (definition.length > 0) throw new ConfigError(definition);

  const findings: ConfigFinding[] = [];
  const keys: ConfigKeySummary[] = [];
  const values: Record<string, Readonly<Record<string, unknown>>> = {};

  for (const section of sections) {
    const loaded: Record<string, unknown> = {};
    for (const [key, declared] of Object.entries(section.fields)) {
      const { spec } = declared;
      const location = { section: section.name, key, owner: spec.owner };
      const raw = source[key];

      if (isMissing(raw)) {
        if (spec.presence === 'required') {
          findings.push({
            ...location,
            code: 'CONFIG_MISSING',
            message: `required; expected ${spec.expected}`,
          });
        } else if (spec.presence === 'default') {
          loaded[key] = wrap(spec.secret, spec.defaultValue);
          keys.push({ ...location, status: 'default', secret: spec.secret });
        } else {
          loaded[key] = undefined;
          keys.push({ ...location, status: 'absent', secret: spec.secret });
        }
        continue;
      }

      const outcome = spec.parse(raw);
      if (!outcome.ok) {
        findings.push({
          ...location,
          code: 'CONFIG_INVALID',
          message: `${outcome.reason}; expected ${spec.expected}`,
        });
        continue;
      }
      loaded[key] = wrap(spec.secret, outcome.value);
      keys.push({ ...location, status: 'set', secret: spec.secret });
    }
    values[section.name] = Object.freeze(loaded);
  }

  if (findings.length > 0) throw new ConfigError(findings);
  return Object.freeze({
    values: Object.freeze(values),
    summary: Object.freeze({ keys: Object.freeze(keys) }),
  });
}
