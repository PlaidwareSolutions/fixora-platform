import { ConfigError, type ConfigFinding } from './error.js';
import type { ConfigField, FieldValue, Presence } from './fields.js';

/**
 * The only prefix that may reach a browser (Railway + Cloudflare Deployment Manifest section 9).
 * Public values are runtime configuration read by the server process; they are never a build-time
 * substitution such as Next.js `NEXT_PUBLIC_*` (FIX-PLAT-001 approved decision S-1).
 */
export const PUBLIC_PREFIX = 'PUBLIC_';
export type PublicKey = `${typeof PUBLIC_PREFIX}${string}`;

export type AnyField = ConfigField<unknown, Presence, boolean>;
export type FieldMap = Readonly<Record<string, AnyField>>;

/** A field a public section may hold: never a secret. */
export type PublicField = ConfigField<unknown, Presence>; // the secret parameter stays at its default, false
export type PublicFieldMap = Readonly<Record<string, PublicField>>;

/** A named group of server-only keys, composed into a deployable's configuration at startup. */
export interface Section<N extends string = string, F extends FieldMap = FieldMap> {
  readonly kind: 'server';
  readonly name: N;
  readonly fields: F;
}

/** A named group of `PUBLIC_*` keys: the only configuration a browser may ever receive. */
export interface PublicSection<
  N extends string = string,
  F extends PublicFieldMap = PublicFieldMap,
> {
  readonly kind: 'public';
  readonly name: N;
  readonly fields: F;
}

/** The loaded values of a section, keyed by environment key. */
export type SectionValues<F extends FieldMap> = { readonly [K in keyof F]: FieldValue<F[K]> };

/** Compile-time guard: a server section never declares a public-prefixed key. */
export type ServerKeyed<F> = { readonly [K in keyof F]: K extends PublicKey ? never : F[K] };

/** Compile-time guard: every key of a public section carries the public prefix. */
export type PublicKeyed<F> = { readonly [K in keyof F]: K extends PublicKey ? F[K] : never };

export function isPublicKey(key: string): key is PublicKey {
  return key.startsWith(PUBLIC_PREFIX);
}

/**
 * Declares a server section. Keys are environment variable names and become the property names
 * of the loaded section, so a use site always shows the variable it depends on. A key with the
 * public prefix is rejected at definition time (`CONFIG_SERVER_KEY_PUBLIC`), at compile time and
 * at runtime.
 */
export function defineSection<N extends string, F extends FieldMap>(
  name: N,
  fields: F & ServerKeyed<F>,
): Section<N, F> {
  const declared: FieldMap = fields;
  const findings: ConfigFinding[] = Object.entries(declared)
    .filter(([key]) => isPublicKey(key))
    .map(([key, declaredField]) => ({
      code: 'CONFIG_SERVER_KEY_PUBLIC',
      section: name,
      key,
      message: `server sections never declare a ${PUBLIC_PREFIX} key; public values belong in a public section`,
      owner: declaredField.spec.owner,
    }));
  if (findings.length > 0) throw new ConfigError(findings);
  const section: Section<N, F> = { kind: 'server', name, fields };
  return Object.freeze(section);
}

/**
 * Declares a public section. Every key must carry the public prefix
 * (`CONFIG_PUBLIC_KEY_PREFIX`) and no field may be a secret (`CONFIG_PUBLIC_SECRET`); both are
 * rejected at definition time, at compile time and at runtime. A server secret therefore cannot be
 * declared public by construction.
 */
export function definePublicSection<N extends string, F extends PublicFieldMap>(
  name: N,
  fields: F & PublicKeyed<F>,
): PublicSection<N, F> {
  const declared: FieldMap = fields;
  const findings: ConfigFinding[] = [];
  for (const [key, declaredField] of Object.entries(declared)) {
    const owner = declaredField.spec.owner;
    if (!isPublicKey(key)) {
      findings.push({
        code: 'CONFIG_PUBLIC_KEY_PREFIX',
        section: name,
        key,
        message: `public sections declare ${PUBLIC_PREFIX} keys only; a key without the prefix is server configuration`,
        owner,
      });
    }
    if (declaredField.spec.secret) {
      findings.push({
        code: 'CONFIG_PUBLIC_SECRET',
        section: name,
        key,
        message: 'a public section never holds a secret; a secret can never reach a browser',
        owner,
      });
    }
  }
  if (findings.length > 0) throw new ConfigError(findings);
  const section: PublicSection<N, F> = { kind: 'public', name, fields };
  return Object.freeze(section);
}
