import { type ConfigSource, loadSections } from './load.js';
import type { PublicSection, SectionValues } from './section.js';
import { type PublicRuntimeConfig, publicRuntimeSection } from './sections/public-runtime.js';
import type { ConfigSummary } from './summary.js';

/** The loaded values of the given public sections, keyed by section name. */
export type PublicSectionsConfig<T extends readonly PublicSection[]> = {
  readonly [S in T[number] as S['name']]: SectionValues<S['fields']>;
};

/** Everything a browser may receive: the public runtime section plus whatever was composed. */
export type PublicConfig<T extends readonly PublicSection[]> = {
  readonly runtime: PublicRuntimeConfig;
} & PublicSectionsConfig<T>;

export interface LoadPublicConfigInput<T extends readonly PublicSection[]> {
  /** `process.env` on the server side of a web client; a plain object in tests. */
  readonly source: ConfigSource;
  /** Public sections beyond `runtime`, each declared with `definePublicSection`. */
  readonly sections?: T;
}

export interface LoadedPublicConfig<T extends readonly PublicSection[]> {
  readonly config: PublicConfig<T>;
  readonly summary: ConfigSummary;
}

/**
 * Loads the public configuration on the server side of a web client. Only declared `PUBLIC_*`
 * keys are read, so a server key present in the same environment can never be emitted. How the
 * loaded object reaches the browser is decided by the client requirement that first needs it;
 * this package defines and validates the contract only.
 */
export function loadPublicConfig<const T extends readonly PublicSection[] = []>(
  input: LoadPublicConfigInput<T>,
): LoadedPublicConfig<T> {
  const { values, summary } = loadSections(
    [publicRuntimeSection, ...(input.sections ?? [])],
    input.source,
  );
  return { config: values as unknown as PublicConfig<T>, summary };
}
