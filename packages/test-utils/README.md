# @fixora/test-utils

Framework-neutral test helpers and the shared Vitest preset. **Test-time only**: depend on it
from `devDependencies`, never from runtime `dependencies`; the workspace validator enforces this.

| Export                                   | Purpose                                                                                                                                                                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FakeClock`                              | deterministic clock: `now()`, `nowIso()`, `epochMillis()`, `advance(ms)`, `set()`                                                                                                                                         |
| `createDeferred<T>()`                    | promise settled from outside the code under test, with a `settled` flag                                                                                                                                                   |
| `@fixora/test-utils/vitest`              | `defineFixoraTestConfig(overrides)` and `fixoraTestDefaults`                                                                                                                                                              |
| `@fixora/test-utils/staff-session-stubs` | the staff apps' browser-suite stubs of the identity provider's backend API and the API, as loopback HTTP servers in the test worker (FIX-SEC-005 Part 2)                                                                  |
| `@fixora/test-utils/leak-check`          | `withoutRandomIds(text)`: the text without its random UUIDs, for a check that a short code appears nowhere                                                                                                                |
| `@fixora/test-utils/pins`                | name pins: `pinnedNames(file, live)` and `sortedNames(live)` hold a live set (routes, keys, tables) equal to a committed file of one name per line, sorted; `FIXORA_UPDATE_PINS=1` rewrites the file (refused under `CI`) |

A package's `vitest.config.ts` is:

```ts
import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

export default defineFixoraTestConfig();
```

The defaults run tests in the Node environment from `src/**/*.test.ts`, refuse to pass when a
package has no tests, and clear and restore mocks and stubs between tests.

Integration suites use `defineFixoraIntegrationConfig`. Vitest cannot stop a test that reaches its time
limit; it runs on and disturbs the next ones. After such a time-out the rest of that file is therefore
reported as skipped, "not run because the one before timed out" (`@fixora/test-utils/stop-after-timeout`).
The timed-out test still fails the run.

This package deliberately defines no platform contract such as a `Clock` port; those belong to
the platform requirements that need them. It depends on no other Fixora package so it can never
form a dependency cycle with the packages it helps test.
