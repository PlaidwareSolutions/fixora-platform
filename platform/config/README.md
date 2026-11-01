# @fixora/platform-config

Typed, fail-fast configuration for every Fixora deployable, with server and public configuration
kept structurally apart. Created by **FIX-PLAT-001**; the first package under `platform/`.

| Item         | Value                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------ |
| Directory    | `platform/config` (Repository & Workspace Specification section 2)                         |
| Entry points | `@fixora/platform-config` (server) and `@fixora/platform-config/public` (browser-safe)     |
| Preset       | `@fixora/tsconfig/library.json`: no Node.js types; the caller injects the source           |
| Dependencies | none at runtime; tooling packages in `devDependencies` only                                |
| Authority    | Initial Deployment Specification sections 29 to 32, 45 and 46; Deployment Manifest 7 to 10 |

## What it does

- **Declares** configuration as sections of typed fields keyed by environment variable name.
- **Loads** a deployable's configuration once, at process startup, from an injected source
  (`process.env`); reads only declared keys and ignores everything else.
- **Fails fast**: one `ConfigError` lists every missing or malformed key of the run, with a stable
  code, the section, the key, the owning requirement and the expected shape. Messages never contain
  a value, secret or not.
- **Keeps secrets out of sight**: a field marked `secret()` loads as a `SecretValue`, which prints
  as `[REDACTED]` in every string, JSON and `util.inspect` path and yields its value only through an
  explicit `reveal()`.
- **Separates public from server configuration**: a public section accepts only `PUBLIC_*` keys
  and never a secret, at compile time and at runtime; the public entry point exposes no server API.

It does not read `.env` files, does not touch the network or the file system, does not exit the
process, and holds no singleton: the deployable owns the loaded object.

## Server usage

```ts
import { loadServerConfig } from '@fixora/platform-config';

const { config, summary } = loadServerConfig({ source: process.env });
config.runtime.APP_ENV; // 'development' | 'staging' | 'production'
config.runtime.SERVICE_NAME; // string
summary.keys; // which keys were set, defaulted or absent; never a value
```

A later requirement adds its own section in its own platform package and the deployable composes
it:

```ts
import { defineSection, field } from '@fixora/platform-config';

export const databaseSection = defineSection('database', {
  DATABASE_URL: field.string({ owner: 'FIX-DATA-001' }).secret(),
  DATABASE_POOL_SIZE: field.integer({ min: 1, max: 100, owner: 'FIX-DATA-001' }).withDefault(10),
});

const { config } = loadServerConfig({ source: process.env, sections: [databaseSection] });
config.database.DATABASE_URL.reveal(); // only where the connection is opened
```

The `runtime` section is always loaded; a composed section may not be called `runtime` and may not
redeclare a key another section owns (`CONFIG_DUPLICATE_SECTION`, `CONFIG_DUPLICATE_KEY`).

## Public usage

```ts
import { loadPublicConfig } from '@fixora/platform-config/public';

const { config } = loadPublicConfig({ source: process.env }); // on the server side of a web client
config.runtime.PUBLIC_APP_ENV; // 'development' | 'staging' | 'production'
```

Public values are **runtime configuration** read by the server process, not a build-time
substitution: this package does not use, and web clients must not rely on, Next.js `NEXT_PUBLIC_*`
inlining (FIX-PLAT-001 approved decision S-1). How the loaded object reaches the browser is decided
by the client requirement that first needs a public value; nothing here renders or ships it.

## Fields

| Constructor                     | Loaded type   | Accepts                                                  |
| ------------------------------- | ------------- | -------------------------------------------------------- |
| `field.string()`                | `string`      | non-empty text; whitespace-only is rejected; not trimmed |
| `field.enum([...values])`       | union of them | exactly one of the values, case-sensitively              |
| `field.integer({ min?, max? })` | `number`      | a safe decimal integer, inclusive bounds                 |
| `field.boolean()`               | `boolean`     | exactly `true` or `false`                                |

Every field starts required and not secret. Modifiers return new fields: `.optional()` (loaded as
`T | undefined`), `.withDefault(value)`, `.secret()`. An absent key and an empty string are both
"missing". Options `description` and `owner` (requirement ID) travel into findings and summaries.
Further kinds (for example URLs) are added here by the requirement that first needs them; the
library preset has no `URL` type and the package stays free of Node.js types.

## Keys defined by FIX-PLAT-001

| Section          | Key               | Type                                   | Presence | Where                |
| ---------------- | ----------------- | -------------------------------------- | -------- | -------------------- |
| runtime (server) | `APP_ENV`         | `development \| staging \| production` | required | every deployable     |
| runtime (server) | `NODE_ENV`        | `development \| test \| production`    | required | every deployable     |
| runtime (server) | `SERVICE_NAME`    | non-empty text (Railway service name)  | required | every deployable     |
| runtime (server) | `SERVICE_VERSION` | non-empty text (build or release id)   | required | every deployable     |
| runtime (public) | `PUBLIC_APP_ENV`  | `development \| staging \| production` | required | the five web clients |

None has a default: a process that does not know what it is does not start. Every other category
of the Initial Deployment Specification section 30 (database, redis, storage, auth, payments, ai,
notifications, maps, security, feature flags, market defaults) is declared by its owning
requirement as a section; none is declared here. Business policy thresholds and feature flags are
not environment configuration (Architecture Constitution section 13; FIX-PLAT-006, FIX-PLAT-007).

## Failure codes

| Code                       | Raised when                                                  | Raised by             |
| -------------------------- | ------------------------------------------------------------ | --------------------- |
| `CONFIG_MISSING`           | a required key is absent or empty                            | load                  |
| `CONFIG_INVALID`           | a present value does not have the declared shape             | load                  |
| `CONFIG_DUPLICATE_KEY`     | two sections declare the same key                            | load, before reading  |
| `CONFIG_DUPLICATE_SECTION` | two sections carry the same name                             | load, before reading  |
| `CONFIG_PUBLIC_KEY_PREFIX` | a public section declares a key without the `PUBLIC_` prefix | `definePublicSection` |
| `CONFIG_PUBLIC_SECRET`     | a public section declares a secret field                     | `definePublicSection` |
| `CONFIG_SERVER_KEY_PUBLIC` | a server section declares a `PUBLIC_` key                    | `defineSection`       |

A finding prints as `CODE [section.key]: message (owner FIX-XXX-nnn)`. These are startup errors,
not API errors; FIX-PLAT-003 owns the application error taxonomy.

## Secrets

`SecretValue` is defence in depth, not permission to log. Secrets must never be written to logs,
telemetry, errors or responses (Architecture Constitution section 20.7; Initial Deployment
Specification section 46; secrets are RESTRICTED data, Data Architecture section 9). Keep
`reveal()` explicit and as close to the actual use as possible, for example where a connection is
opened, and never store the revealed value in a long-lived structure. Summaries and error messages
never contain values of any field.

## Boundaries

- Consumed only through its two entry points; the workspace validator and the architecture suite
  enforce the package contract. It imports no domain (`ARCH_FOUNDATION_DOMAIN_IMPORT`) and no other
  Fixora package at runtime.
- The browser import gate exists (**FIX-SEC-001**): `ARCH_BROWSER_SERVER_IMPORT` of the
  architecture suite rejects a browser-bound module of a web client that imports this package's
  server entry; only `/public` is browser-safe. This package makes the server entry unnecessary for
  a browser and adds no rule of its own.
- Startup call sites belong to the process bootstraps: FIX-API-001 for `fixora-api`; the worker
  bootstrap gap recorded by FIX-REPO-002 is unchanged; FIX-DEP-001 for the `fixora-ai-worker`
  placeholder (`apps/ai-worker/src/bootstrap.ts`), whose AI and media processing has no owner yet;
  the five Next.js servers gain their call with the requirement that first consumes a value.
- Environment templates (`.env.example`, `apps/*/.env.example`) list names and comments only.
