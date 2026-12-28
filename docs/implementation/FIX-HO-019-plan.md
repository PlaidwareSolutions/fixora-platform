# FIX-HO-019 - Phase 1 Plan and Implementation Record (homeowner: offline and read-only resilience)

**Requirement:** `docs/requirements/wave-7/FIX-HO-019.md` (Wave 7, sequence 17 of 19, P1; owner platform; client Homeowner only). No server change, no API contract change, no migration, no event, no new dependency.
**Review tier:** **HIGH** (raised by the lane lead from the requirement's STANDARD: data the server returned is now kept on the person's device and shown by the service worker while offline). Security and privacy review of D-3 to D-9.
**Branch:** `req/FIX-HO-019`, from `claude/project-thread-ftdmb7` at `88d22bc4d` (it carries FIX-HO-015, the service-history route and the `/history` screen, pull request #546, not yet merged; this requirement depends on it). Not pushed by the builder; the lane lead opens the pull request.
**Decision rule:** the owner removed the plan-approval gate (2026-10-31) and on 2026-12-01 told the lanes to proceed on the recommended options; every decision below is the recommended option, built at once. No founder, legal or commercial value is set here.
**Binding:** OD-W7-20 (**lead-adopted 2026-11-23, option A**, founder round 19 "lead-adopted under the founder's standing delegation": offline reads limited to the property summary and service history text, cleared at sign-out, never scope, sign-off, payment, eligibility, policy, signed media links or the inbox); FD-14 F-4 (**open**: the retention of data stored on devices is the founder's); OD-HO-001-04 item 7 (the founder's 30-day homeowner session); Client Experience Standard sections 10, 12 to 14, 26, 29 to 31; Homeowner App Specification sections 11, 12, 14, 17 and the amendment of 2026-11-27 (nothing of the inbox on the device); Architecture Constitution section 17 (a worker never bypasses authentication, authorization, policy or audit; local sensitive data minimised); ADR-0013 (the session is a bearer header to a separate API origin; `credentials: 'omit'`, `cache: 'no-store'`); FIX-HO-003 D6 (data dropped on 403, 404, an ended session and sign-out; never presented as current); FIX-HO-018 D2 to D7, D14 and hand-off H-3; FIX-HO-015 hand-off H-4.

**Contradiction noted (section 7):** the FIX-HO-015 plan calls OD-W7-20 "OPEN; placeholder B". The register (`docs/execution/wave-7/founder-decisions-needed.md`) and founder round 19 record it lead-adopted at option A on 2026-11-23, as the FIX-HO-018 plan does. The register governs; this plan applies A.

## 1. Understanding

On a poor connection the homeowner app must stay useful and honest. Three things are built: (1) the two reads OD-W7-20 A approves, the property summary and the service history text, are kept on the device after the server answered them, and shown, marked with when Fixora last confirmed them and that they may be out of date, when the server cannot be reached; this includes a cold start or a navigation with no connection, where the service worker's offline fallback shows them; (2) every critical mutation is proven, one by one, never to be treated as committed without the server's answer; (3) everything kept is deleted at sign-out and whenever the session that fetched it ends. The server stays the authority: the kept copy is never shown as current, never used to decide anything, and replaced by the server's answer as soon as one arrives.

### 1.1 Facts read on the branch (`88d22bc4d`)

| # | Fact | Where |
| --- | --- | --- |
| F1 | The worker caches only `/_next/static/**`; a navigation is network-first, **never stored**, and its failure returns an inline no-script offline page with its own `default-src 'none'` CSP. Every cross-origin request (the API) is not intercepted. Activation deletes every cache whose name starts with `fixora-homeowner-` except this build's static cache; the switched-off worker deletes all of them and unregisters | `apps/homeowner/src/lib/pwa/sw-script.ts` |
| F2 | The API is another origin, called with a bearer header, `credentials: 'omit'`, `cache: 'no-store'`; the worker never sees an API answer | `packages/api-client/src/client.ts`; ADR-0013 |
| F3 | Pages carry a per-request CSP nonce and are `no-store` (FIX-HO-001 D10); a cached page would replay a nonce. Next's client navigation to a dynamic page fetches the server; when that fails it falls back to a full navigation, which the worker answers | `src/proxy.ts`; FIX-HO-018 D3 |
| F4 | Screen data lives in component state (`useRevalidatingLoad`): refetched on a new key, on return to the tab, on `online` and on retry; **kept, labelled "may be out of date", only through a retryable failure** (`unavailable`, `timeout`, `offline`, `unexpected`); dropped on 403, 404, an ended session and sign-out | `lib/property-dashboard/revalidating-load.ts`, `use-revalidating-load.ts` |
| F5 | The property summary on `/property?property=` is `PropertySummary`: the address line and the market, service region and community names (`addressLine`, `geographyRows`), read by `getPropertyTwin` together with equipment and facts | `components/property/property-screens.tsx`, `property-views.tsx`, `lib/property-dashboard/views.ts` |
| F6 | The history screen reads `getProperty` (for the time zone) and `listServiceHistory` pages; each entry is the completion instant, the source label, the trade, and current findings, installed parts and outcome **as text**, with the server's instants; no price, payment, photo or link to media | `lib/history/load.ts`, `read.ts`, `components/history/history-view.tsx` |
| F7 | The session controller runs its `onSignOut` cleanups at sign-out **and** when a different (or unknown) person arrives; its state moves to `signed_out`, `session_expired`, `unavailable` (provider unreachable: nothing is decided) | `packages/auth-client/src/session.ts` |
| F8 | Every submission goes through `submitCommand` / `runCommand`: one intent (one `Idempotency-Key`) per submission, kept in memory across retries, success only on the server's 2xx; no offline queue exists in the homeowner app | `lib/commands.ts`, `lib/use-server.ts`, `packages/api-client/src/command.ts` |
| F9 | Device storage today: `localStorage` `fixora.homeowner.pwa` (install flags, no person data); `sessionStorage` the auth-client keys; no IndexedDB; Cache Storage only the static cache | `lib/pwa/local-state.ts`; FIX-HO-018 D7 |
| F10 | The reporter accepts only allowlisted funnel names (pinned by count) and closed values | `lib/reporting.ts` |
| F11 | Component tests render static markup in Node (no DOM library); the worker body is tested in a `vm` sandbox with fake caches; browser specs with workers allowed run in the `pwa` Playwright project | `vitest.config.ts`; `sw-script.test.ts`; `tests/e2e/src/playwright.config.ts` |
| F12 | FD-14 F-4 (retention of data stored on devices) is open; no founder window exists. The homeowner session is at most 30 days from its start (OD-HO-001-04 item 7, `HOMEOWNER_SESSION_MINUTES`) | `docs/01-business/founder-decisions/FD-14-retention-consent.md`; `lib/sign-in-provider.ts` |

## 2. Decisions

| # | Decision | Chosen | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | **App shell offline** | Unchanged in kind: navigations stay network-first and never stored; on failure the worker builds the fallback itself (no script, strict CSP). New: a failed navigation to `/property` or `/history` gets a **kept-read page** (D-7) instead of the bare offline page when something is kept; every other path gets the existing offline page | Caching HTML or the RSC payload for an offline shell (each page carries a per-request nonce; pages are `no-store`; a cached page could also hold another person's data) |
| D-2 | **What is kept (OD-W7-20 A)** | Exactly two kinds, by construction (a closed `kind`): **`property`**, the summary the dashboard shows (address line; market, service region and community names); **`history`**, the service-history entries the screen showed (completed instant, source label, trade label, current findings', parts' and outcome's text, quantities and instants, the corrected-records sentence), all as **display text** built by the same word lists and formatters as the screens. Not kept: equipment and facts (option C was not adopted), any id but the property id (no work-order or request id, no links), scope, sign-off, payment, eligibility, policy, signed media links, the inbox and every other read | Keeping the raw API JSON (more fields than the screen shows: minimisation); keeping the equipment list (OD-W7-20 option C, not adopted) |
| D-3 | **Where** | **Cache Storage**, one cache `fixora-homeowner-kept-v1`, entries under same-origin synthetic keys `/__kept/v1/property/<id>` and `/__kept/v1/history/<id>`, each a JSON record `{v:1, kind, propertyId, name, heading, confirmedAt, confirmedText, keepUntil, blocks}`. **Written only by the page** (`lib/offline/kept-reads.ts`) from a server answer; **read by the page** (D-6) **and by the worker** (D-7) to render the fallback. The worker still stores nothing | The worker caching API answers (cross-origin, bearer-authenticated; the worker would have to tell approved from never-cache responses and the session from another, Constitution 17); `localStorage` (the worker cannot read it; synchronous); IndexedDB (more code for the same exposure; the worker already uses Cache Storage) |
| D-4 | **How long (FD-14 F-4 open)** | Until the **earliest** of: sign-out; a person change on the tab; the session ending (`signed_out` found at any time, `session_expired`); a 403 or 404 on that home's read; the home missing from the server's list of the person's homes; a new build's worker activating (F1: any `fixora-homeowner-` cache but the static one is deleted); the worker switch (F1); and **`keepUntil` = confirmed time + the session's maximum length (30 days, OD-HO-001-04 item 7)**: the session that fetched the read cannot outlive that instant, so the copy cannot either (the requirement's "a cached read never outlives the session that fetched it"). This is a placeholder bound, **not** a founder retention window: when FD-14 F-4 names a shorter one, it replaces `KEEP_AT_MOST_MS` (one constant). A record past `keepUntil` is deleted when found, by the page or the worker, and never shown | A retention window of engineering's choosing (FD-14 F-4 is the founder's); no bound offline (an expired session's copy could be shown on a device left offline) |
| D-5 | **Writing** | Only from a **fresh** server success (never from data already marked stale), only while the session the screen was mounted for is current (`session.bind().current()`), and only for a signed-in person. A write that races a clear is undone: the store counts clears and deletes its own entry if a clear ran while it wrote. A record over 256 KiB (an engineering bound against filling the device) is not kept and the older copy of that home is forgotten. Storage errors never fail the screen | Writing from a stale answer (the copy would get a newer confirmed time than the data); writing without a person check (a sign-out during the read would leave the first person's copy) |
| D-6 | **Showing in the page (stale-while-revalidate)** | On `/property?property=` (the summary) and `/history?property=` (the list), while the first load is in flight and when it fails with a retryable state and nothing is held in memory, the kept copy is shown in a **kept-read panel**: "Last confirmed by Fixora on {time in the home's zone}" and either "Checking with Fixora for anything newer." or "You are offline or Fixora could not be reached, so this may be out of date." with Try again. The server's answer replaces it at once; a 403 or 404 drops it from the screen and the device. The panel never offers an action. Every record read is checked (version, kind, id, shape, bounds, `keepUntil`); anything else is deleted and reported `kept_read_rejected`, never guessed at | Showing the kept copy as the page (it would read as current); showing it only after a failure (the requirement asks stale-while-revalidate) |
| D-7 | **Showing in the worker's fallback** | On a failed navigation to `/property?property=<uuid>` or `/history?property=<uuid>` the worker reads that record, checks it as D-6 (and deletes it when past `keepUntil` or unreadable) and returns a page built in the worker: same no-script, `default-src 'none'` CSP, `no-store`, `503`; every value inserted as escaped text; headed "You are offline", then "This is what Fixora last confirmed on {time}. It may be out of date.", the kept blocks, a link to the other kept kind of the same home when present, and Try again. `/property` or `/history` without a home lists the homes kept on the device (their names link to their kept pages). Nothing kept: the existing offline page | A script in the fallback page (it would need a CSP for a script and a stored bundle); rendering from page-held state (none survives a navigation) |
| D-8 | **Classification and encryption** | **Personal data, ordinary category:** the home's address and area names (the person's home location) and the household's service record text (what technicians found and installed). No credential, token, payment, price, media link, health or special-category data. **The `owner` field (D-15)** is a pseudonymous identifier: the SHA-256 digest of the provider's user id, so personal data; it is written and deleted with its record, and it gives no protection against anyone with access to the device (it only stops the app showing one person's copy to another). **Not encrypted:** any key the page can use to decrypt sits beside the data in the same origin (script running in the origin reads both); the threat left, reading the device's disk, is the operating system's full-disk encryption's to meet. Minimisation (D-2), the session bound (D-4) and clearing (D-4, D-9) are the controls | WebCrypto with a non-extractable key in IndexedDB (no protection against code in the origin; adds a second store the worker must also open; no named threat it closes) |
| D-9 | **Clearing at sign-out and on every session end** | `wireKeptReads(session, kept)` in `app-context.tsx`: `session.onSignOut` (sign-out and person change) deletes the whole cache; a session state of `signed_out` (found by restore, by another tab, by the cap) or `session_expired` deletes it too; `unavailable` (the provider cannot be reached) decides nothing and deletes nothing | Clearing per entry (a missed key survives); clearing only on the sign-out button (an expired or capped session would leave its copy) |
| D-10 | **Critical mutations offline** | `lib/offline/mutations.ts` classifies **every** non-GET operation the app calls (a source scan fails on an unclassified one): critical (booking: `createServiceRequest`, `rescheduleAppointmentAsHomeowner`; cancellation: `cancelAppointmentAsHomeowner`; scope approval: `approveScopeChange`, `rejectScopeChange`; sign-off: `recordCustomerSignoffAsHomeowner`, `recordCustomerConcern`; policy and safety decisions: `acceptTerms`, `grantConsent`, `withdrawConsent`, `checkCaseSafety`, `submitDiagnosticCase`; account decisions: `requestAccountDeletion`, `cancelAccountDeletion`, `closeOwnAccount`; payment has no screen) or not, each with a reason. For each critical one, a test sends it through the real API client and `submitCommand` with the network down: **not committed** (`ok: false`, state `offline`), nothing written to device storage, **nothing sent by itself** when the network returns, and committed **only** by the server's answer to the person's own resend, which reuses the same `Idempotency-Key` (the intent kept in memory: "preserve the intent locally where safe and require server confirmation after reconnect"). No offline queue (out of scope) | A pre-check of `navigator.onLine` on every screen (it lies both ways; the transport's failure is the truth, and the screens that have one keep it); queuing critical intents (out of scope; section 12) |
| D-11 | **Drafts and media** | Unchanged: drafts (intake answers not yet sent, forms) live in component memory, survive a lost connection on the page (nothing reloads by itself; FIX-HO-018 holds updates on critical pages), and an interrupted upload resumes as FIX-HO-005 built it. **Not persisted to the device** | Writing drafts to storage (more personal data on the device, with no approved classification or retention; free text could include anything) |
| D-12 | **Reconnect** | The screens already refetch on `online` and on return to the tab (F4); a kept copy shown in the page is replaced by that answer. Nothing is replayed | |
| D-13 | **Telemetry (CES section 29; OD-W7-21 A fields only)** | Funnel `network_offline`, `network_online` (window events, once per transition), `kept_read_shown` (state `property` or `history`, code `checking` or `offline`). Error `kept_read_rejected` (code `unknown_version` or `malformed`). Names, the route and closed codes only: never an id, an address, a time or any text | |
| D-15 | **Owner of each copy; the hook's decisions (fix round, review M-1, m-1, m-2)** | Every record carries `owner`: the SHA-256 (hex) of `fixora-kept:` + the provider subject of the person signed in when it was written (`ownerTag`; the subject itself is never stored). A record is shown only to the same tag; a record of another tag deletes every copy on the device and reports `another_person` (a second person signed in on the browser without the first signing out). An unknown subject keeps and shows nothing. The worker cannot know who is signed in offline: it shows a record with no session check (stated in OD-HO-019-01). The hook's rules live in `lib/offline/kept-controller.ts` (`loadKept`, `settleKept`, `retainListed`), tested; the hook only calls them (pinned by a source scan). "Current" is the person the screen was mounted for **and** the session status `signed_in`, checked before and after every read and write (m-2). `clear` deletes the cache, else each entry, else reports `kept_read_clear_failed` (m-1). **Accepted residual risk (m-2):** a sign-out in another tab deletes the cache, but this tab's session controller does not learn of it until its own next session check; a write this tab makes in that gap can leave a copy. It is tagged with the signed-out person's owner, never shown to anyone else, bounded by `keepUntil`, and deleted by this tab's next `signed_out` state | Storing the subject in clear; a `storage`-event cross-tab channel (the auth client has none; a new mechanism for one residual gap) |
| D-14 | **Shared code** | App-local (`apps/homeowner/src/lib/offline/`, `components/offline/`); the worker part stays in `lib/pwa/sw-script.ts`. FIX-HO-018 H-1's `pwa-core` lift is not this requirement's | A package now (one consumer) |

## 3. Acceptance criteria and rules mapped to tests

| Criterion or rule | Test | Broken by hand (section 8.3) |
| --- | --- | --- |
| AC-1 the app shell loads offline | `sw-script.test.ts` (existing offline page; kept page only on `/property` and `/history`); e2e `ho-019-offline.spec.ts` | |
| AC-1 approved reads load offline, marked with their last-confirmed time | `sw-script.test.ts` "kept reads" (property, history, index, escaping, no script, CSP, `keepUntil`, malformed, id mismatch, worker never stores); `kept-reads.test.ts` (build, round trip, validation); `kept-read-view.test.tsx` (last-confirmed line, offline vs checking); e2e (offline cold start shows both kept pages with the time and no script) | `keepUntil` not checked in the worker; text not escaped; confirmed line removed |
| Only the approved reads, never the never-cache list or inbox | `kept-reads.test.ts` (closed kinds; builders emit only the summary and history fields, no id but the property, no `http` link); `source-scan.test.ts` (only the two screens call `keep`; nothing in the app writes Cache Storage, `localStorage` or IndexedDB elsewhere) | a third kind accepted |
| Cached data never presented as current | `kept-read-view.test.tsx` (every panel says last confirmed and checking or out of date); `kept-reads.test.ts` (D-5: no write from stale data) | write from stale |
| AC-2 no critical mutation commits offline (each) | `mutations.test.ts`: one case per critical operation; the source scan of non-GET operations | `submitCommand` treating `offline` as committed; an operation removed from the list |
| AC-3 sign-out clears every cached read | `kept-reads.test.ts` (`clear`, the write racing a clear); `wire.test.ts` (sign-out, person change, `signed_out`, `session_expired` clear; `unavailable` does not); e2e (sign out, then offline: the kept pages are gone, no `/__kept/` entry remains) | the `onSignOut` wiring removed; the race guard removed |
| 403/404 and removed homes drop the copy | `kept-reads.test.ts` (`forget`, `retain`); `kept-state.test.ts` (pure decision: forget on `forbidden`/`not_found`) | |
| Telemetry | `reporting.test.ts` (names pinned), `network.test.ts` | |

## 4. Open decisions and gaps

- **FD-14 F-4 (founder):** the device retention window. Placeholder (D-4) until 2026-12-01: never longer than the session that fetched the read could last (30 days from confirmation at most); superseded by the provisional 7 days (amendment below), cleared at sign-out and on every session end. Raised in the register as **OD-HO-019-01**.
- **OD-W7-20:** lead-adopted A; applied as written.

## 5. Out of scope

An offline mutation queue; push notifications; persisted drafts; keeping the equipment list, facts, records, scope, completion, inbox or any other read; any server, contract or configuration change; `packages/pwa-core`.

## 6. Hand-offs

| # | Hand-off | To |
| --- | --- | --- |
| H-1 | When FD-14 F-4 names a device retention window, set `KEEP_AT_MOST_MS` in `lib/offline/kept-reads.ts` to the shorter of it and the session length; nothing else changes. **Done provisionally 2026-12-01:** OD-HO-019-01 option B, 7 days, adopted under the owner's standing instruction; the founder may still confirm or change it | Lead, after the founder |
| H-2 | A screen that wants a third kept read needs an OD-W7-20 change first, then a new `kind` in `kept-reads.ts`, the worker's `KEPT_KINDS`, and the source-scan allowlist in the same pull request | Any later requirement |
| H-3 | FIX-HO-020: `network_offline`, `network_online`, `kept_read_shown`, `kept_read_rejected` join the analytics baseline; the kept-read panel and the worker's kept page join the screen audit | FIX-HO-020 |
| H-4 | FIX-HO-018 H-1 (`pwa-core` lift): the kept cache name and its worker reader move with `sw-script.ts` | FIX-TECH-015 or later |
| H-5 | Staging check: on a phone, sign in, open a home and its history, switch to airplane mode, reopen the app: both kept pages with the last-confirmed time; sign out online, airplane mode again: the plain offline page | Lead or owner |

## 7. Contradictions with higher-authority sources

- FIX-HO-015 plan (D-11, section 4) says OD-W7-20 is open at placeholder B; the register and founder round 19 say lead-adopted A. A governs (the register is the decision record); FIX-HO-015's screen stored nothing, which this requirement now changes under A.

## 8. Completion record

### 8.1 What was built

| Area | Files |
| --- | --- |
| Kept reads: builders, record check, store (Cache Storage), size bound, race guard, `retain`, `forget`, `clear` | `apps/homeowner/src/lib/offline/kept-reads.ts` |
| When a kept read is shown, written, forgotten (pure) | `lib/offline/kept-state.ts` |
| Screen hook (read on mount, write from fresh answers for the mounted person, forget on 403/404, `kept_read_shown`); `useRetainKept` on the two home lists | `lib/offline/use-kept-read.ts` |
| Clearing on sign-out, person change, `signed_out`, `session_expired` | `lib/offline/wire.ts`, wired in `lib/app-context.tsx` (`AppServices.kept`) |
| Network transition reports | `lib/offline/network.ts`, started in `AppProviders` |
| Critical and other mutations, classified | `lib/offline/mutations.ts` |
| Kept-read panel | `components/offline/kept-read-view.tsx` |
| Screens | `components/property/property-screens.tsx` (`Twin`, `PropertyList`), `components/history/history-screen.tsx` (`HistoryScreen`, `ChooseHome`) |
| Worker: kept-read fallback on `/property` and `/history`, index of kept homes, escaping, record check, `keepUntil` | `lib/pwa/sw-script.ts` (`KEPT_CACHE`, `KEPT_PATH`, `KEPT_VERSION` live here so the worker and the page share them) |
| Reporting names (3 funnel) | `lib/reporting.ts` (count pinned at 48) |
| Browser spec; `pwa` project now matches `ho-01[89]-*` and `chromium` ignores them | `tests/e2e/src/specs/ho-019-offline.spec.ts`, `tests/e2e/src/playwright.config.ts` |
| Docs | this record; `apps/homeowner/README.md`; Homeowner App Specification amendment of 2026-12-01 (section 11); register entry OD-HO-019-01; stale "placeholder B" comments in `history-screen.tsx`, `history/load.ts`, `sw-script.ts` corrected |

No server, contract, generated file, migration, event, dependency or configuration changed.

### 8.2 Deviations from the plan

- D-6: after the server has answered once on a screen, a later load of the same home ("Show older work", a retry) shows its own loading state, not the kept copy (a list flipping to the kept copy and back would read as a change). The kept copy is still shown if that load then fails and nothing is held in memory.
- D-6: the in-page panel replaces only the summary area on `/property?property=`; the equipment and facts of the dashboard are not kept and show nothing until the server answers (D-2).

### 8.3 Rules broken by hand (each restored afterwards; the tree was clean after each)

| Rule broken | Named test | Result |
| --- | --- | --- |
| Worker: `keepUntil` not checked | `sw-script.test.ts` T-SW-K4 | failed |
| Worker: kept text not escaped | T-SW-K3 | failed |
| Worker: kept reads on any path | T-SW-K7 | failed |
| `wireKeptReads`: the `onSignOut` cleanup removed | `wire.test.ts` T-WI-2 | failed |
| `wireKeptReads`: the session-end subscription removed | T-WI-4 | failed |
| Store: the guard after the write removed | `kept-reads.test.ts` T-KR-9 | failed |
| Store: `clear` made a no-op | T-KR-11 | failed |
| A third kind (`equipment`) accepted | T-KR-4 | failed |
| Written from data already marked stale | `kept-state.test.ts` T-KS-5 | failed |
| The last-confirmed line removed from the panel | `kept-read-view.test.tsx` T-KV-1 | failed |
| `submitCommand` treating `offline` as committed | `mutations.test.ts` T-MU-4 (every critical operation) | failed |
| `approveScopeChange` dropped from the critical list | T-MU-1 | failed |
| Browser: `wireKeptReads` not called in `app-context.tsx` (rebuilt) | `ho-019-offline.spec.ts` "... sign-out deletes them" (the `/__kept/` keys after sign-out) | failed |
| Fix round: `loadKept` showing a read that resolved after a person change | `kept-controller.test.ts` T-KC-2 | failed |
| Fix round: writing from a stale success (`freshAnswer` replaced by `phase === 'success'`) | T-KC-5 | failed |
| Fix round: a 403 or 404 not forgetting | T-KC-7 | failed |
| Fix round: `useRetainKept(state)` removed from `PropertyList`, then from `ChooseHome` | `source-scan.test.ts` T-SC-4 (each) | failed |
| Fix round: a decision (`freshAnswer`) made in the hook instead of the controller | T-SC-5 | failed |
| Fix round: the owner tag not checked on read | `kept-reads.test.ts` T-KR-16 | failed |
| Fix round: `clear` with no per-entry fallback | T-KR-19 | failed |
| Fix round, browser: the owner tag not checked on read (rebuilt) | `ho-019-offline.spec.ts` "another person signed in on the same browser ..." | failed |
| Second fix round (m-c): `keptDeps` `current` without the `signed_in` check | `kept-controller.test.ts` T-KC-10 | failed |
| Second fix round (m-d): the worker's owner-shape check removed | `sw-script.test.ts` T-SW-K10 | failed |

### 8.4 Fix round (independent HIGH review, 2026-12-01)

Merged `origin/main` (FIX-HO-015 is on main as #546; no conflict; the progress report as main has it). M-1: the hook's decisions moved to `kept-controller.ts` with tests T-KC-1 to T-KC-9, the list screens' `useRetainKept` pinned (T-SC-4), the hook pinned to the controller (T-SC-5), and the owner tag added (D-15) so that a second person on the same browser sees nothing (T-KR-16, browser spec). m-1: the clear fallback (T-KR-19). m-2: the session status checked before and after every read and write; the cross-tab gap recorded as accepted residual risk (D-15). m-3, m-4: OD-HO-019-01 carries an engineering-proposed value labelled not adopted, and says plainly that the worker's offline page has no session check. m-5: dated notes in the FIX-HO-015 plan. Validation after the fix round: homeowner 132 files, 1086 tests; Playwright `--project=pwa --project=chromium ho-003 ho-015 ho-018 ho-019`: 40 passed (3 in ho-019).

Second fix round (re-review minors): D-8 classifies the `owner` field (m-a); OD-HO-019-01 says the worker's offline page does not check the tag (m-b); the screen's dependency builder is `keptDeps` in `kept-controller.ts`, tested (T-KC-10 to T-KC-12, m-c); the worker's owner-shape check is tested (T-SW-K10, m-d). Homeowner after it: 132 files, 1090 tests.

### 8.5 Validation (2026-12-01)

- `turbo run lint typecheck test --filter=./apps/homeowner`: pass; 131 files, 1067 tests (75 new: 66 in `lib/offline` and `components/offline`, 9 worker tests T-SW-K1 to K9). Lint: 0 errors, 1 warning that was there before (`diagnose-views.tsx`).
- `turbo run lint typecheck --filter=@fixora/e2e-tests`: pass.
- Playwright, locally (Chromium 1243 under the 1.64 runner's expected 1248 path; CI uses its own install): `--project=pwa --project=chromium ho-002 ho-003 ho-015 ho-018 ho-019`: 52 passed (the new spec's 2, FIX-HO-018's 18 with the worker, and the property and history screens' mocked and live specs).
- `prettier --check` on every touched file: clean.
- `tests/architecture` `vitest run src`: 39 files, 287 tests, pass.
- `node --test "scripts/**/*.test.mjs"`: 1534 tests, 1531 pass, 1 skipped, 2 fail: the Railway spend `--write` refusal test (file permissions in this sandbox only), and `progress-metrics.test.mjs` "the committed report agrees with a fresh computation" with `MERGED_COMMIT_WITHOUT_DONE_STATUS FIX-HO-019` (this branch's commits name the requirement while its status stays READY: the builder does not set the status; the lane lead sets DONE and runs `node scripts/reconcile.mjs --sync` in the completing pull request, owner decision 2026-11-29).

**Amendment 2026-12-01 (OD-HO-019-01, provisional).** The owner's standing instruction (2026-12-01) adopts engineering's recommended option B: `KEEP_AT_MOST_MS` is now 7 days from the confirmed time (`KEPT_WINDOW_MS`), still never longer than the session. D-4's "30 days" placeholder is superseded by this; FD-14 F-4 stays the founder's to confirm.

**Amendment 2026-12-28 (D-4, the ops switch-off).** D-4 already ends every kept read at the worker switch, but the page went on keeping them, so a switched-off build wrote the summary and the history again. `createKeptReads` now takes `SERVICE_WORKER_ENABLED`: switched off, it deletes what is kept when the app loads, and keeps and shows nothing (T-KR-20, T-KR-21, T-SC-6). Left: a page of the earlier build that is still open can keep one again; it goes at the next load of the app, or at sign-out.
