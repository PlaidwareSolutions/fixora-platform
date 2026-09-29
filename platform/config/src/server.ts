import { type ConfigSource, loadSections } from './load.js';
import type { Section, SectionValues } from './section.js';
import { type RuntimeConfig, runtimeSection } from './sections/runtime.js';
import type { ConfigSummary } from './summary.js';

/** The loaded values of the given sections, keyed by section name. */
export type SectionsConfig<T extends readonly Section[]> = {
  readonly [S in T[number] as S['name']]: SectionValues<S['fields']>;
};

/** A deployable's server configuration: the runtime section plus whatever it composed. */
export type ServerConfig<T extends readonly Section[]> = {
  readonly runtime: RuntimeConfig;
} & SectionsConfig<T>;

export interface LoadServerConfigInput<T extends readonly Section[]> {
  /** `process.env` in a deployable; a plain object in tests. */
  readonly source: ConfigSource;
  /** Sections beyond `runtime`, each declared with `defineSection` by its owning requirement. */
  readonly sections?: T;
}

export interface LoadedServerConfig<T extends readonly Section[]> {
  readonly config: ServerConfig<T>;
  readonly summary: ConfigSummary;
}

/**
 * Loads a deployable's server configuration at process startup: always the runtime section, plus
 * the sections passed in. Throws one `ConfigError` listing every problem; never returns a partial
 * configuration and never exits the process, which is the bootstrap's decision.
 */
export function loadServerConfig<const T extends readonly Section[] = []>(
  input: LoadServerConfigInput<T>,
): LoadedServerConfig<T> {
  const { values, summary } = loadSections(
    [runtimeSection, ...(input.sections ?? [])],
    input.source,
  );
  return { config: values as unknown as ServerConfig<T>, summary };
}
