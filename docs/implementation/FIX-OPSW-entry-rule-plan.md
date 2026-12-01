# FIX-OPSW entry rule - Plan and Implementation Record (credential reviewers enter Operations)

**Source:** founder round 32 (owner decision): an operations agent enters the Operations app and the credential workbench with `credential.review.read` alone and sees credential work only, not the diagnosis review queues.
**Branch:** `req/FIX-OPSW-entry-credential-only`, from `origin/train/3-base` at `e7d97821` (FIX-OPSW-007 Part 1 merged into the train).
**Review tier:** HIGH (the client's admission rule changes; presentation only, but it is the front door of a staff app). No server, contract, migration, event, permission key or configuration key changes; no count pin moves.
**Binding:** ADR-0012 R19 (the permission list in the client is navigation, never authority: every call is authorised by its route); FIX-OPSW-001 D3 to D5 (deny by default, the server's answer decides); FIX-SEC-004 D7 (admission is the context plus one staff-only read); FIX-SEC-005 Part 2b (the shared `@fixora/staff-shell`). Granting `credential.review.read` to the `ops_agent` role is another lane's change (session B), not this one.

## 1. Facts verified in the code (base `e7d97821`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | The shared shell takes one entry key: `decideContext(data, entryPermission: string)` and `accessFromResult(result, entryPermission: string)` grant only when the server's list holds that key | `packages/staff-shell/src/access.ts` | Extended to a key or a non-empty list (D-1) |
| F2 | `NavEntry.permission` is one key; `navigationFor` shows an entry whose key is in the list | same file | Extended the same way, so the Operations home entry can name either key (D-2) |
| F3 | Operations binds the entry key `diagnostic.review.read`; the home and AI review entries use it, the credential entry uses `credential.review.read` | `apps/operations/src/lib/access.ts` | The entry becomes the list of both keys (D-3) |
| F4 | Management binds the single key `policy-version.read` through the same shared functions | `apps/management/src/lib/access.ts` | Unchanged; its tests must pass untouched (D-1) |
| F5 | Admission makes a second, staff-only read after `GET /me`: always `listHumanReviewQueue` (permission `diagnostic.review.read`). A credential-only person would be refused there and never admitted | `apps/operations/src/lib/load-access.ts` | The second read follows the person's key (D-4) |
| F6 | `listTechnicianActivationReview` is a staff route (`staff: true`: second factor and the staff session age), permission `credential.review.read`, already forwarded by the backend-for-frontend | `apps/api/src/routes/supply.ts`; `apps/api/src/pins/staff-routes.txt`; `src/lib/server/forwarded-operations.ts` | It can stand in as the admission read for a credential-only person (D-4) |
| F7 | The pages hold no permission check: the gate admits, and each screen reads its data on mount. A person admitted by one key who types the other surface's address would mount its screen and send its reads | `apps/operations/src/app/ops/**/page.tsx` | Page-level gating before the screen mounts (D-5) |
| F8 | The home page links both queues unconditionally | `apps/operations/src/app/ops/page.tsx` | It shows only the surfaces the list allows (D-6) |
| F9 | `ShellContext` carries the user id and degraded state, not the permission list | `apps/operations/src/lib/shell-context.tsx` | The shell frame adds the list (D-5) |
| F10 | The e2e harness answers the admission path `diagnostic-reviews` by default; the credential stub answers `technician-activation-reviews` | `apps/operations/e2e/fixtures.ts`, `credential-stub.ts` | The new spec uses the credential stub's handler and counts the requests the API stub received |

## 2. Decisions

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | Shared entry rule | `decideContext` and `accessFromResult` take `EntryPermission = string \| readonly string[]`. A string behaves exactly as before; a list grants when the server's list holds any key of it; an empty list grants nobody (fail closed). Management passes its single key unchanged | A second function for lists (two rules to keep in step); making every app pass a list (a needless change to Management) |
| D-2 | Shared navigation | `NavEntry.permission` takes the same type; an entry shows when the list holds any of its keys; an empty list shows nothing. A helper `holdsAny(permissions, required)` is exported for the page gate | A per-app filter (copies the rule) |
| D-3 | Operations keys | `DIAGNOSIS_REVIEW_PERMISSION = 'diagnostic.review.read'`, `CREDENTIAL_REVIEW_PERMISSION = 'credential.review.read'`, `OPERATIONS_ENTRY_PERMISSIONS = [both]`. Navigation: home by either, "AI review" by the diagnosis key only, "Credential review" by the credential key only | A new Operations entry key (no key may be added here; the server holds none) |
| D-4 | Admission read | After `GET /me` grants: a holder of `diagnostic.review.read` is checked with `listHumanReviewQueue` as today (both keys included, so nothing changes for current reviewers); a credential-only holder with `listTechnicianActivationReview` (`limit=1`). The data is discarded in both cases | Always the credential read (changes the proven path of every current reviewer); both reads (a refusal of one surface would deny the other) |
| D-5 | Page gate | `RequirePermission` (`src/components/require-permission.tsx`) wraps each surface's pages: `/ops/ai-review` and `/ops/ai-review/{id}` need `diagnostic.review.read`, `/ops/credentials` and `/ops/credentials/{id}` need `credential.review.read`. Without the key it renders the refusal state (`data-state="forbidden"`) and does not mount the screen, so no read of that surface is sent. The shell frame passes the server's list down through `ShellContext`. Presentation only: the routes still refuse on their own | A redirect to the home (hides why); relying on the server's 403 alone (sends a read the person cannot make, and shows a screen error, not a refusal) |
| D-6 | Home | Links only the surfaces the list allows, and names no hidden one. The placeholder line about later queues stays | A disabled link (names a hidden surface) |

None of these is a Constitution section 31 trigger: a client presentation rule over existing routes and keys, inside ADR-0012 R19.

## 3. Acceptance to tests

| Rule | Tests |
| --- | --- |
| Shared: one key unchanged, a list admits by any key, an empty list denies; navigation the same | `packages/staff-shell/src/shell.test.tsx` (entry and navigation cases) |
| Operations: either key admits, neither is forbidden; navigation per surface | `apps/operations/src/lib/access.test.ts` |
| Admission read follows the key; credential-only never calls the diagnosis queue | `apps/operations/src/lib/load-access.test.ts` |
| Page gate and home per key | `apps/operations/src/components/require-permission.test.tsx` |
| Both entry keys are seeded keys, staff only | `apps/operations/src/lib/seed.contract.test.ts` |
| Browser: credential-only, diagnosis-only, both, neither | `apps/operations/e2e/specs/entry-rule.spec.ts` |
| Management unchanged | `apps/management` unit suite, untouched |

## 4. Out of scope

Granting `credential.review.read` to `ops_agent` (session B); any server or contract change; a per-surface admission read on every navigation (the routes refuse on their own).

## 5. Implementation record

Built as planned; no decision changed.

- **Shared** (`packages/staff-shell/src/access.ts`, `index.ts`): `EntryPermission`, `holdsAny`; `decideContext`, `accessFromResult` and `NavEntry.permission` take a key or a list. A string is tested exactly as before (`includes`). Management is untouched.
- **Operations** (`apps/operations`): `src/lib/access.ts` (`DIAGNOSIS_REVIEW_PERMISSION`, `CREDENTIAL_REVIEW_PERMISSION`, `OPERATIONS_ENTRY_PERMISSIONS`, navigation per surface); `src/lib/load-access.ts` (admission read by key); `src/lib/shell-context.tsx` and `src/components/shell-frame.tsx` (the list handed to the pages); `src/components/require-permission.tsx` (`RequirePermission`, `DiagnosisReviewOnly`, `CredentialReviewOnly`); `src/components/operations-home.tsx` (the home's links by key; pages may not import `lib/`, a source scan enforces it, so the key tests live in components); the four surface pages wrapped; `src/lib/source-scan.test.ts` (the admission read `listTechnicianActivationReview` added to the pinned call list).
- **Tests:** `packages/staff-shell/src/shell.test.tsx` (+5); `src/lib/access.test.ts`, `src/lib/load-access.test.ts`, `src/components/require-permission.test.tsx` (new), `src/lib/seed.contract.test.ts` (both entry keys: declared once with no resource type, granted to `platform_admin`, granted to staff-kind roles only, in no household cell; written so that a later `ops_agent` grant, a staff role, still passes); `e2e/specs/entry-rule.spec.ts` (new: credential-only, diagnosis-only, both, neither; requests counted at the API stub).
- **Docs:** `apps/operations/README.md` (the entry rule, the admission read), `packages/staff-shell/README.md`.

Break by hand (each restored; only the restored state is committed):

| Mutation | Failed |
| --- | --- |
| Entry rule back to `diagnostic.review.read` only | `access.test.ts` (either key admits), `load-access.test.ts` (4 credential-only cases), browser: credential-only |
| `credential.review.read` also mounts the AI review pages | `require-permission.test.tsx` (AI review with the credential key), browser: credential-only |
| Navigation shows "AI review" for either key | `access.test.ts` (2), `require-permission.test.tsx` (1), browser: credential-only |
| Home links credential review without the key | `require-permission.test.tsx` (diagnosis-only), browser: diagnosis-only |
| Shared: a single key matched by namespace (changes Management's entry) | `shell.test.tsx` (single key equals a one-key list) |
| Shared: an empty list admits | `shell.test.tsx` (3) |
| Shared: a string entry ignored | `shell.test.tsx` (2) and the Management unit suite (4) |
| Admission read always the diagnosis queue | `load-access.test.ts` (credential-only) |
| Review round: a granted re-ask keeps the union of the old and new lists (shared `nextAccess`) | `shell.test.tsx` (2 narrowing cases); `require-permission.test.tsx` (the AI review gate after `[diagnosis, credential]` narrows to `[credential]`) |
| Review round: an AI review page not wrapped in its gate | `source-scan.test.ts` (every page under `app/ops/ai-review` wraps its screen in `DiagnosisReviewOnly`) |
| Review round: the technician workbench page wrapped in the diagnosis gate | `source-scan.test.ts` (every page under `app/ops/credentials` wraps its screen in `CredentialReviewOnly`, never the other gate) |

Hand-offs:

- **The `ops_agent` grant needs the whole read set (session B).** `credential.review.read` admits a person to the shell and the credential queue, but the technician workbench also reads the technician, its credentials, its eligibility, its blocks and its override history, whose routes require `technician.read`, `credential.read`, `technician.eligibility.read`, `risk.eligibility-block.read` and `risk.manual-override.read`. A grant of `credential.review.read` alone lets an operations agent in and shows the queue, but every workbench read is refused by its route. The grant must carry that whole set (and the decision keys the agent is meant to use).
- **Unit runs use the built shared package.** The applications import `@fixora/staff-shell` from its `dist`, so after a change to the shared package rebuild it (`pnpm --filter @fixora/staff-shell run build`) before running the application suites; otherwise they test the old shared code.
- The existing FIX-OPSW-007 contract test "the credential review screens: the navigation key" still asserts that every `credential.review.read` grant names `platform_admin`; the lane that grants it to `ops_agent` must widen that test (this change did not, to stay out of that lane's scope).
