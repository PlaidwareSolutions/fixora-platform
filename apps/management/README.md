# @fixora/management-web

| Item            | Value                                                              |
| --------------- | ------------------------------------------------------------------ |
| Directory       | `apps/management`                                                  |
| Railway service | `management-web` (Deployment Manifest section 13)                  |
| Form            | desktop-first privileged web application, highly restricted access |
| Specification   | `docs/03-apps/management-app-specification.md`                     |
| Local dev port  | 3005 (`pnpm --filter @fixora/management-web dev`)                  |

Created by **FIX-REPO-002** as a buildable Next.js skeleton; **FIX-MGMT-001** gives it its front door:
an access gate that admits only a signed-in staff account the server approves, with two factors and
the 8-hour staff session, and the shell every later Management screen sits inside. Record:
`docs/implementation/FIX-MGMT-001-plan.md`.

> **Rule R-1: no administrator may use real data in this application, and its sign-in variables must
> not be set on any deployed service, until FIX-SEC-005 is complete (its Part 3: the edge binding and
> the live proof, AC-14) and the owner actions of OD-W8-13 (hostname, Cloudflare Access) are done.**
> The shell is built and proven on stubs only. Since FIX-SEC-005 Part 2 the session transport is the
> staff backend-for-frontend (ADR-0013 option C): see "The backend-for-frontend" below.

## The shared staff shell (OD-W8-28 A, FIX-SEC-005 Part 2b)

The gate, the second-factor screens, the sign-in form, the draft store, the notices, the reporter, the
headers and the client services are the shared `@fixora/staff-shell`, which Operations uses too. This
app passes its profile (`src/lib/app-context.tsx`: brand, home path, its sentences of the access copy,
its admission reads, its shell frame and notice) and keeps its own entry permission, navigation, the
online-only notice and `actionsAllowed`, the recent sign-in helper and its settings.

## The access gate

Every page, including a path that does not exist, is inside one gate in the root layout
(`@fixora/staff-shell` `access-gate.tsx`). Nothing of the application renders until the server has said yes.
The decision is `gate()` in `@fixora/staff-shell` `gate.ts`, a pure function of whether sign-in is configured, the
session state and the server's answer. The screens (`data-state`) are those of the Operations shell:
`not_available`, `sign_in_required`, `signed_out`, `session_expired`, `provider_unavailable`,
`forbidden`, `not_registered`, `account_restricted`, `second_factor_required`, `unavailable`, `offline`,
`timeout`, `rate_limited`, `unexpected`, and the shell. The address never changes while signing in, so a
deep link is kept.

**Admission is two reads** (`src/lib/load-access.ts`): `GET /api/v1/me` (`getCurrentUserContext`:
registered, `ACTIVE`, the entry permission in the server's list), then `GET /api/v1/manage/policies`
(`listPolicies`, data discarded): `/me` declares no staff rule, and the staff-grant rule of
`platform/auth` applies the second factor and the 8-hour session to every `/manage` read. Its
`AUTH_MULTI_FACTOR_REQUIRED` opens the second-factor screen; `AUTH_SESSION_TOO_OLD` (from any call,
`@fixora/staff-shell` `session-limit.ts`) signs the person out and says why. `GET /me/permissions` is not read: its
permission is a homeowner key (plan D3).

**The entry permission** (`src/lib/access.ts`) is `policy-version.read`: no Management key exists, and
the gate admits `platform_admin` only (OD-0012-3 answered "not now", founder round 23). That key is
held by `platform_admin` alone, by no household role, and is not among the operations agent's powers
(OD-W8-03 B). `src/lib/seed.contract.test.ts` ties all three to the seed. The app holds no role name;
the navigation follows the server's permission list (ADR-0012 R19).

## Drafts, connectivity and the recent sign-in

- What an administrator types belongs in the in-memory draft store above the gate (`@fixora/staff-shell` `drafts.ts`;
  Operations amendment A-43): cleared on sign-out, when a different or unknown person signs in after
  an ended session, and when access is refused for the person. A failure of the server or network
  keeps the last grant with a notice.
- Online-only for authoritative actions (specification section 11): while offline or degraded,
  `useShell().actionsAllowed` is false and a notice says changes are switched off; on reconnect the
  gate asks the server again, and screens refetch before enabling edits.
- `src/lib/recent-sign-in.ts` asks `confirmRecentSignIn` before a power action's confirmation; a
  refused recent sign-in shows the sign-in form in place with "sign in again to confirm it is you",
  keeping what was typed. The server enforces the 15 minutes on every power route itself. No screen
  uses it yet.

## Configuration

Runtime keys as for every web client (`.env.example`); the keys below are optional because no Railway
service carries them yet (OD-W8-13; FIX-SEC-005 plan section 12.5). Public: `PUBLIC_API_BASE_URL`
(the API origin; with the identity provider only this application's server calls it) and
`PUBLIC_AUTH_PROVIDER` (`none`, `fixture` in development only, or the identity provider). Server only,
required together with the identity provider: `STAFF_APP_ORIGIN` (this application's exact public
origin), `STYTCH_PROJECT_ID`, `STYTCH_SECRET` (sealed by the owner) and `STYTCH_ENV`; and, on a local
machine and in the browser suite only, `STAFF_PROVIDER_API_ORIGIN`, refused unless `APP_ENV=development`
and no `RAILWAY_*` variable is set (never on a deployed service, Development included). Without them
the app shows `not_available` and calls nothing; `/health` answers 503 `misconfigured` when the
configuration does not load, including the provider selected without its server keys.

## The edge check (FIX-SEC-005 Part 3; ADR-0015)

The request hook (`src/proxy.ts`) runs the edge check first, on every request but `/health` (the
hosting platform's probe does not come through the edge), static assets included: the request must
carry a valid Cloudflare Access assertion (`Cf-Access-Jwt-Assertion`: RS256, signed by a key the
team's own endpoint publishes, issued by the team for this application's audience tag, inside its own
validity window). Anything else is answered `403 Forbidden` with no detail, or `503` when no signing
key could be read at all, before a page, a session route or the forwarder is reached, so a request
that goes around the edge to the hosting platform's address gets nothing. Server-only keys, set
together, neither a secret: `STAFF_EDGE_ACCESS_TEAM_DOMAIN` (`<team>.cloudflareaccess.com`) and
`STAFF_EDGE_ACCESS_AUDIENCE`. Without them a deployed service (any `RAILWAY_*` variable) and every
environment but Development refuses every request; only a local machine in Development runs with the
check off. A refusal is written to standard error as one structured line per reason at most every ten
seconds (`staff_edge_access_refused`, the service, a closed reason, a count), never anything of the
request. The check stands in front of, never instead of, this application's own sign-in, second
factor and session rules. The verifier is `@fixora/platform-security/edge-access`; the shared
composition is `staffAppEdgeAccess` of `@fixora/platform-auth-stytch/staff-app`. No hostname is bound
yet: binding, the manifests and the live proof follow the owner's OD-W8-13 actions.

## The backend-for-frontend (FIX-SEC-005 Part 2)

The same layer as Operations, one implementation: `@fixora/platform-auth/staff-session` (the cookie,
the origin check, the store, the `/session` routes, the forwarder) composed by
`@fixora/platform-auth-stytch/staff-app` (the configuration section, the deployed-service rule, the
provider adapter, the process-wide holder). This app adds only `src/app/session/[[...action]]/route.ts`,
`src/app/api/v1/[...path]/route.ts`, its cookie `__Host-fixora-mgmt` and its forwarded operations
(`src/lib/server/forwarded-operations.ts`: `getCurrentUserContext`, `listPolicies`,
`confirmRecentSignIn` and each screen's operations, held equal to the calls by the source scan). The browser holds only the HttpOnly
cookie, talks only to its own origin (`connect-src 'self'`) and loads no vendor SDK.

## The markets screen (FIX-MGMT-002)

`/manage/markets` lists the markets, their service regions with their ZIP coverage and their
communities (`listMarkets`), and runs the governed geography commands: rename a market or set its
time zone (`updateMarket`), rename a region (`renameServiceRegion`), open or close it
(`openServiceRegion`, `closeServiceRegion`), replace its ZIP list (`updateServiceRegionCoverage`, the
added and removed ZIPs shown before "Confirm" and the server's answer after), apply the current list
again (the repair for homes created before their ZIP was covered) and rename a community
(`renameCommunity`). The page mounts only for a holder of `geography.read` (the page gate,
`src/components/require-permission.tsx`); every command is authorised by its route
(`geography.manage`). No create or activate control (OD-W8-09) and no waitlist count (OD-W8-11:
`getWaitlistDemand` is neither called nor forwarded). Record: `docs/implementation/FIX-MGMT-002-plan.md`.

**The command layer** (`src/lib/commands/`) is what every Management screen uses: the generated client,
renewal once (never on `AUTH_RECENT_SIGN_IN_REQUIRED`), one `Idempotency-Key` per submission from the
draft store (reused on a retry of the same body, new when the body changes), refusals by code with a
closed id, plain text and an effect (deny by default), and a confirmation step (`ActionPanel`) that
states the change before anything is sent. Mutation controls are not rendered while the shell says
actions are not allowed, and are off while a screen's data is stale or being read again.

## The trades screen (FIX-MGMT-003)

`/manage/trades` lists every trade with its skills (`listTradesWithSkills`; retired codes shown as
retired with the date) and runs `createTrade`, `createSkill`, `retireTrade` and `retireSkill`. The page
mounts only for a holder of `trade.manage`. A code is checked against the contract pattern before it is
sent and shown back in full before "Confirm", because it can never be corrected or deleted. All four
commands are power actions: the recent sign-in refusal opens the sign-in in place, keeps what was typed
and sends the same request again after. Record: `docs/implementation/FIX-MGMT-003-plan.md`.

## The policy screens (FIX-MGMT-004)

`/manage/policies` lists every declared or registered policy with its owner and its activated versions
(`listPolicies`) and, for a holder of `policy-decision.read`, looks up one recorded decision
(`getPolicyDecision`). `/manage/policies/{policyName}` shows the policy's versions in every state with
scope and window (`listPolicyVersions`), a version's values on request (`getPolicyVersion`), and, for a
holder of `policy-version.create`, a draft form generated from the policy's declared parameters
(`listPolicies` `parameters`; OD-W8-21 A, no free JSON) with the scope, the optional window and the
governed placeholder ("not decided yet"). No control edits a version's content. Record:
`docs/implementation/FIX-MGMT-004-plan.md`.

## The policy lifecycle (FIX-MGMT-005)

On the same screen, "Move a version on" offers each version's next steps (ADR-0010 PE-12) to the
holder of each step's permission: validate a draft (`validatePolicyVersion`), approve a validated one
(`approvePolicyVersion`; the server refuses its author outside Development, PE-19), activate an
approved one (`activatePolicyVersion`; the statement names the version it replaces and refuses a
back-dated start before sending), retire an active one or abandon one never active
(`retirePolicyVersion`). All but validate take a reason and are power actions (a sign-in from the last
15 minutes, offered in place). "Simulate a request" (`previewPolicy`, `policy.preview`) shows what the
version in force answers and records nothing; it cannot evaluate a draft (G-RISK-014-1), and its
context is typed as JSON (G-MGMT-005-1). Record: `docs/implementation/FIX-MGMT-005-plan.md`.

## The lowest job prices (FIX-MGMT-008)

`/manage/pricing` (`trade.manage`) shows the lowest price of a job for each trade and place, in dollars, with the
next step of each row. A price is a version of the policy `service.minimum-job-price`, so the page calls the
policy routes above: enter a price (`createPolicyVersion`), make it ready (`validatePolicyVersion`), approve it
as a second person, start it, stop it, or enter an earlier one again. Every amount entered here is sent as a
placeholder, which Production refuses. Amounts are read and written only in `src/lib/pricing/price-list.ts`, with
`@fixora/money`. Record: `docs/implementation/FIX-MGMT-008-plan.md`.

## The support contact (FIX-MGMT-008 Part 2)

`/manage/config` (`business-setting.read`) shows the phone number, email address and hours on the support
pages of the homeowner and contractor apps, the new contact on its way, and its next step: write one
(`draftBusinessSettingChange`), make it ready (`validateBusinessSettingChange`), approve it as a second
person, start it, throw it away, or go back to the one before. Every contact entered here is sent as a
placeholder (a number kept for fiction, an address no mail can reach), which Production refuses. Record:
`docs/implementation/FIX-MGMT-008-part-2-plan.md`; ADR-0024.

## The partners screen (FIX-MGMT-009)

`/manage/partners` (`ecosystem.partner.read`) shows every partner with its entitlements and, for a
holder of `ecosystem.integration.read`, each integration's state, last connection test, webhook
endpoints (scheme and host only, as the server returns them) and credential references (by purpose
only). A holder of `ecosystem.attention-item.read` sees the open items needing a person (OD-W10-14 A).
The commands are FIX-ECO-002's and FIX-ECO-005's routes, each offered only for the state the
integration machine allows and to the holder of its key, each a staff power action with a statement
and confirmation: create a partner or an integration, grant or revoke an entitlement (the closed list
only), register or retire an endpoint, add or retire a credential reference, configure, test,
activate, degrade, recover, disable, and resolve an item. No secret is entered, held or shown: a
credential is the name of a Railway variable (OD-W10-06 A). Health is the recorded test result only;
nothing changes state by itself (OD-W10-11). The screen replaces the audited script (OD-W10-13) only
after rule R-1 is lifted. Part 2 adds "send a test delivery": one signed `WEBHOOK_TEST` delivery
to one endpoint, offered with `ecosystem.integration.configure` while the integration is active or
degraded and the partner holds a current `WEBHOOK_TEST` entitlement; the entitlement reads and writes
use the `/v2` routes, which publish that key. Record: `docs/implementation/FIX-MGMT-009-plan.md`.

## The feature flag screen (FIX-MGMT-006)

`/manage/flags` (gate and navigation: `feature-flag.read`) lists the flags declared in code
(`listFeatureFlags`) with their owner, description, version, rules in force and the proposal waiting
for a second person. A holder of `feature-flag.propose` proposes a change, the full ordered rule list
edited from the rules in force (`proposeFeatureFlagRollout`, kind `change`), or a rollback to the
version before the current one (kind `rollback`), both against the version read; the confirmation
lists the rules now and after, and what turns on or off. A holder of `feature-flag.decide` approves
(`approveFeatureFlagRollout`; never the proposer, founder round 27) or declines
(`declineFeatureFlagRollout`; the proposer's own decline is a withdrawal). Propose and approve are
power actions; every command takes a reason. A rule names only environment, market, trade and cohort,
with an optional percentage: no flag control exists for a permission, consent or safety rule
(Architecture Constitution section 13). A flag cannot be created here, and exposure is not shown (no
read exists, G-MGMT-006-1). Record: `docs/implementation/FIX-MGMT-006-plan.md`.

## The AI versions screen (FIX-MGMT-007)

`/manage/ai` (gate and navigation: `ai-rollout.read`) shows the model, prompt and rule version set
live in the environment the server names (`listAiRollouts`, `listAiVersions`; other environments are
not visible from here), the proposal waiting for a second person, and the earlier rollouts. A holder
of `ai-rollout.propose` proposes a prompt change, a rule change or both with the model unchanged, or
a rollback to an earlier superseded rollout (`proposeAiRollout`), against the active rollout read and
with an evidence reference the server records and does not check. A holder of `ai-rollout.decide`
approves (`approveAiRollout`; never the proposer, OD-W9-17) or declines (`declineAiRollout`; the
proposer's own decline is a withdrawal). A holder of `ai-version.register` registers a prompt, rule
or model version (`registerPromptVersion`, `registerRuleVersion`, `registerModelVersion`), which
changes nothing that runs; the model's provider is the active model's, never typed. Register, propose
and approve are power actions. No control changes the model in use, the provider or the switch-off:
a model change needs the owner's approval, which has no mechanism yet (OD-DIAG-011-01,
G-MGMT-007-2); the provider and the switch-off are configuration (ADR-0016). A rollout never removes human
review or the deterministic safety rules.

Evidence (Part 2) is shown beside the sets and decides nothing. The set that runs and the proposal
waiting each show the three evaluation figures of that exact set (`getModelEvaluationAgreement`,
FIX-INT-006): a figure is the counts the server sent ("29 of 37") or the words of why it is
withheld, never zero and never a percentage; on main every figure is withheld until the owner names
the minimum group size (OD-W9-15). The month's recorded AI cost (`getAiCost`, FIX-DIAG-012; the
server's current month, this environment only) is shown beside the $50 monthly ceiling (OD-W2-12)
as a statement with no control: the ceiling is monitored and never a hard stop. A cost with unpriced
answers is said to be a floor, a reached ceiling is said, and nothing says the cost is under it. An
evidence read that is refused or malformed is said to be unread (`ai_evidence_unread`) and never
fails the screen or switches a command off. Record: `docs/implementation/FIX-MGMT-007-plan.md`.

## The campaign screens (FIX-MGMT-010)

`/manage/campaigns` (gate and navigation: `campaign.read`) lists the campaigns, newest first and a
page at a time (`listCampaigns`), and the audiences with their criteria in words (`listAudiences`).
A holder of `campaign.draft` creates a draft (`createCampaign`; the one decided type, the seasonal
maintenance reminder, is shown and never chosen) and adds a criterion to a new audience or to one no
campaign version names yet (`createSegment`): the attribute is one of the three open ones (open
service region, marketing consent, communication preference; equipment type and past service wait
for counsel, OD-W9-22, and are not offered) and the value is a code or an identifier, never free
text. `/manage/campaigns/{campaignId}` shows one campaign (`getCampaign`), its versions, its recorded
decisions and each run's recipient counts (`getCampaignRun`; counts only), and offers the command
the server accepts from its state: add a version naming an audience (`createCampaignVersion`),
validate the newest version (`validateCampaign`), approve and schedule with a date and time (of the person's own computer) in
the future (`scheduleCampaign`; holder of `campaign.approve`, never offered to the campaign's
creator or validator, and the server refuses every other drafter, OD-W9-06), then start, pause and
complete (`startCampaignRun`, `pauseCampaign`, `completeCampaign`; holder of `campaign.run`).
Approving and starting are power actions. No person, recipient, attribution or lifecycle state is
read or shown (D-11). A validated campaign cannot be withdrawn and a scheduled one cannot be
cancelled: no route exists (G-MGMT-010-1). The marketing switch is stated, not shown
(G-MGMT-010-2). Record: `docs/implementation/FIX-MGMT-010-plan.md`.

## The analytics screens (FIX-MGMT-011)

`/manage/analytics` (gate and navigation: `analytics.read`) shows what the platform measures (the
reviewed metric list, `listAnalyticsCatalog`), the state of the one set of counts every figure is
worked out from, and the newest figures across the metrics (`getAnalyticsDashboardProjection`, only
while the counts are up to date). `/manage/analytics/{metricKey}` shows one metric: every listed
version, its figures by period and place (`getAnalyticsMetric`) and per service region
(`getAnalyticsGeoDensity`, the finest place a figure exists for). A figure is printed only when the
server marks it shown; otherwise the cell says why it is withheld, and while the owner has not named
the minimum group size (OD-W9-15) every figure is withheld and a standing notice says so. The screen
works out no total, average or percentage of its own; whether shown figures can still reveal a
withheld one is the server's open question (OD-INT-002-02). A holder of
`analytics-metric.define` records the next listed version of a metric (`defineAnalyticsMetric`;
nothing is typed but the reason), and a holder of `analytics-projection.rebuild` starts a rebuild of
the counts (`rebuildAnalyticsProjection`; the statement says that figures older than the 30 days of
events the platform holds are lost). Both are power actions. No person, household or model
evaluation is read or shown (D-10); a metric with no recorded version is not asked for. Platform
health (FIX-OBS-003) has no staff read and is not shown (G-MGMT-011-1). Record:
`docs/implementation/FIX-MGMT-011-plan.md`.

## The access screens (FIX-MGMT-012)

`/manage/access` (gate and navigation: `user.read`) finds an account by the exact contact email its
person saved and verified (`findUsersByEmail`, the address in the body only; when none is found the page says how to
find the account by its number), lists accounts by status and role a page at a time
(`listUsers`), and shows the staff role changes waiting for a second person (`listRoleChangeRequests`)
with approve and decline. `/manage/access/{userId}` shows one account by identifier, status and roles
(`getUser`), its role history (`listRoleAssignments`) and, for the holder of each key: give a role, only
from the roles the server's catalog lists (`listRoles`, added by this requirement), take one away,
suspend, reinstate, close (at the version read), and the logged reveal of the contact addresses. A
staff role is never changed by one person: it is proposed (`proposeRoleChange`) and applied by another
administrator's approval (`approveRoleChange`, OD-W8-04 B). Every command but a decline is a power
action with a reason. No name or address is shown except in the answer of a reveal, which is kept
nowhere. Record: `docs/implementation/FIX-MGMT-012-plan.md`.

## The audit history (FIX-MGMT-013)

`/manage/audit` (gate and navigation: `audit-event.read`, `platform_admin` only) lists the
administrative changes the server recorded (`listAuditEvents`), newest first and a page at a time,
filtered by area (a resource type: accounts, role assignments, staff role changes, markets, trades,
skills, policy versions, audit reveals), by the account that acted and by a time window. Each entry
shows its action, time, actor and record, links to where the record is managed, and says whether a
reason and before and after summaries were recorded. Their text is shown only on a per-entry reveal
(`revealAuditEvent`, `audit-event.reveal`, added by this requirement; founder round 31,
OD-PLAT-009-01 A): a power action with a reason, recorded by the server without the text, and shown
once and kept nowhere. Every read and every reveal writes its own audit row. Record:
`docs/implementation/FIX-MGMT-013-plan.md`.

## One confirmation and rollback (FIX-MGMT-014)

Every mutation on every screen goes through `Command` (`src/components/common/command.tsx`), which
requires the contract operation it sends and the reason it records (`null` when the command takes
none). Under each statement the confirmation says the same things everywhere
(`ConfirmationFacts`): the reason recorded, or that the command records none; the sign-in rule when
the server makes the operation a power action (`src/lib/commands/power-actions.ts`, held equal to
the server's list pinned in `apps/api/src/pins/power-actions.txt`); and that the change is a new
entry in the audit history, never an edit of one. The server still enforces the sign-in on the
command. Rollback is a new governed change (OD-W8-22 A): "Start a new draft from <version>" fills
the draft form from an earlier policy version, which then goes through the whole lifecycle; after a
coverage replace, the list it took away can be put back as a new replace; a role is revoked. Record:
`docs/implementation/FIX-MGMT-014-plan.md`.

## Analytics catalogue (FIX-MGMT-015)

Every report goes through the redacting reporter (`@fixora/staff-shell`, `createReporter`): a kind,
a closed name, the route pattern, a closed state and, on an error, the correlation id; never an id,
a name, an email address, a reason or a session value (the reporter drops any other field). No
vendor is chosen, so the sink sends nothing outside development (OD-W8-26 A). Actor and action
accountability (specification section 15) is the server's: every change and every reveal writes an
audit row naming the account that acted, and the correlation id on a read or command error report
joins it to the server's logs (the shell's sign-in and second-factor reports carry none). The source scan (`report-catalog.test.ts`) holds every report name and action name in
the source to this table.

| Name                           | Kind   | Route                                     | When                                                                 | State                           |
| ------------------------------ | ------ | ----------------------------------------- | -------------------------------------------------------------------- | ------------------------------- |
| `access_denied`                | error  | first path segment                        | the gate refused the person (shell)                                  | the refusal                     |
| `access_check_failed`          | error  | first path segment                        | the gate could not ask the server (shell)                            | the failure                     |
| `sign_in_failed`               | error  | `/`                                       | a sign-in step was refused (shell)                                   | the failure                     |
| `second_factor_enrolled`       | funnel | `/manage`                                 | an authenticator was set up (shell)                                  |                                 |
| `second_factor_verified`       | funnel | `/manage`                                 | the second factor was confirmed (shell)                              |                                 |
| `second_factor_failed`         | error  | `/manage`                                 | a second-factor step was refused (shell)                             | the reason                      |
| `session_limit_reached`        | error  | first path segment                        | the server ended a staff session for its age (shell)                 |                                 |
| `markets_opened`               | funnel | `/manage/markets`                         | the markets screen opened                                            |                                 |
| `markets_load_failed`          | error  | `/manage/markets`                         | its read failed                                                      | the refusal                     |
| `market_configuration_changed` | funnel | `/manage/markets`                         | a geography command succeeded                                        | `<action>:ok`                   |
| `market_action`                | error  | `/manage/markets`                         | a geography command was refused or failed                            | `<action>:refused` or `:failed` |
| `trades_opened`                | funnel | `/manage/trades`                          | the trades screen opened                                             |                                 |
| `trades_load_failed`           | error  | `/manage/trades`                          | its read failed                                                      | the refusal                     |
| `trade_configuration_changed`  | funnel | `/manage/trades`                          | a trade command succeeded                                            | `<action>:ok`                   |
| `trade_action`                 | error  | `/manage/trades`                          | a trade command was refused or failed                                | `<action>:refused` or `:failed` |
| `policies_opened`              | funnel | `/manage/policies`                        | the policies screen opened                                           |                                 |
| `policies_load_failed`         | error  | `/manage/policies`                        | its read failed                                                      | the refusal                     |
| `policy_opened`                | funnel | `/manage/policies/[policy]`               | a policy opened                                                      |                                 |
| `policy_versions_load_failed`  | error  | `/manage/policies/[policy]`               | its read failed                                                      | the refusal                     |
| `policy_decision_load_failed`  | error  | `/manage/policies`                        | the decision lookup (on the policies list) failed                    | the refusal                     |
| `policy_version_changed`       | funnel | `/manage/policies/[policy]`               | a draft or lifecycle step succeeded                                  | `<action>:ok`                   |
| `policy_action`                | error  | `/manage/policies/[policy]`               | a draft or step was refused or failed                                | `<action>:refused` or `:failed` |
| `price_list_opened`            | funnel | `/manage/pricing`                         | the price list opened                                                |                                 |
| `price_list_load_failed`       | error  | `/manage/pricing`                         | its read failed                                                      | the refusal                     |
| `price_list_changed`           | funnel | `/manage/pricing`                         | a price was entered or a step succeeded                              | `<action>:ok`                   |
| `price_list_action`            | error  | `/manage/pricing`                         | a price or a step was refused or failed                              | `<action>:refused` or `:failed` |
| `config_opened`                | funnel | `/manage/config`                          | the support contact page opened                                      |                                 |
| `config_load_failed`           | error  | `/manage/config`                          | its read failed                                                      | the refusal                     |
| `config_changed`               | funnel | `/manage/config`                          | a contact was written or a step succeeded                            | `<action>:ok`                   |
| `config_action`                | error  | `/manage/config`                          | a contact or a step was refused or failed                            | `<action>:refused` or `:failed` |
| `access_opened`                | funnel | `/manage/access`                          | the access screen opened                                             |                                 |
| `access_read`                  | error  | `/manage/access`                          | its read failed                                                      | the refusal                     |
| `account_opened`               | funnel | `/manage/access/[user]`                   | an account opened                                                    |                                 |
| `account_read`                 | error  | `/manage/access/[user]`                   | its read failed                                                      | the refusal                     |
| `access_changed`               | funnel | `/manage/access`, `/manage/access/[user]` | an access command succeeded (section 15 `privileged_access_changed`) | `<action>:ok`                   |
| `access_action`                | error  | `/manage/access`, `/manage/access/[user]` | an access command was refused or failed                              | `<action>:refused` or `:failed` |
| `audit_history_viewed`         | funnel | `/manage/audit`                           | the audit history opened (section 15)                                |                                 |
| `audit_load_failed`            | error  | `/manage/audit`                           | its read failed                                                      | the refusal                     |
| `audit_row_revealed`           | funnel | `/manage/audit`                           | a reveal succeeded                                                   | `<action>:ok`                   |
| `audit_action`                 | error  | `/manage/audit`                           | a reveal was refused or failed                                       | `<action>:refused` or `:failed` |
| `partners_opened`              | funnel | `/manage/partners`                        | the partners screen opened                                           |                                 |
| `partners_load_failed`         | error  | `/manage/partners`                        | its overview read failed                                             | the refusal                     |
| `partner_load_failed`          | error  | `/manage/partners`                        | one partner's read failed                                            | the refusal                     |
| `partner_integration_changed`  | funnel | `/manage/partners`                        | a partner or integration command succeeded (section 15)              | `<action>:ok`                   |
| `partner_action`               | error  | `/manage/partners`                        | a partner or integration command was refused or failed               | `<action>:refused` or `:failed` |
| `flags_opened`                 | funnel | `/manage/flags`                           | the feature flag screen opened                                       |                                 |
| `flags_load_failed`            | error  | `/manage/flags`                           | its read failed                                                      | the refusal                     |
| `flag_changed`                 | funnel | `/manage/flags`                           | a flag command succeeded (section 15 `flag_changed`)                 | `<action>:ok`                   |
| `flag_action`                  | error  | `/manage/flags`                           | a flag command was refused or failed                                 | `<action>:refused` or `:failed` |
| `ai_opened`                    | funnel | `/manage/ai`                              | the AI versions screen opened                                        |                                 |
| `ai_load_failed`               | error  | `/manage/ai`                              | its read failed                                                      | the refusal                     |
| `ai_evidence_unread`           | error  | `/manage/ai`                              | an evaluation or cost evidence read failed (the screen still shows)  | `<read>:<refusal>`              |
| `ai_rollout_changed`           | funnel | `/manage/ai`                              | an AI version command succeeded (section 15 AI rollout)              | `<action>:ok`                   |
| `ai_rollout_action`            | error  | `/manage/ai`                              | an AI version command was refused or failed                          | `<action>:refused` or `:failed` |
| `campaigns_opened`             | funnel | `/manage/campaigns`                       | the campaigns list opened                                            |                                 |
| `campaigns_load_failed`        | error  | `/manage/campaigns`                       | its read, or a read of an older page, failed                         | the refusal                     |
| `campaign_opened`              | funnel | `/manage/campaigns`                       | one campaign opened (the path's identifier is not sent)              |                                 |
| `campaign_load_failed`         | error  | `/manage/campaigns`                       | its read failed                                                      | the refusal                     |
| `campaign_changed`             | funnel | `/manage/campaigns`                       | a campaign or audience command succeeded                             | `<action>:ok`                   |
| `campaign_action`              | error  | `/manage/campaigns`                       | a campaign or audience command was refused or failed                 | `<action>:refused` or `:failed` |
| `analytics_opened`             | funnel | `/manage/analytics`                       | the analytics overview opened                                        |                                 |
| `analytics_load_failed`        | error  | `/manage/analytics`                       | its read failed                                                      | the refusal                     |
| `analytics_metric_opened`      | funnel | `/manage/analytics`                       | one metric opened (the path's key is not sent)                       |                                 |
| `analytics_metric_load_failed` | error  | `/manage/analytics`                       | its read failed                                                      | the refusal                     |
| `analytics_changed`            | funnel | `/manage/analytics`                       | an analytics command succeeded                                       | `<action>:ok`                   |
| `analytics_action`             | error  | `/manage/analytics`                       | an analytics command was refused or failed                           | `<action>:refused` or `:failed` |

The actions (`<action>` in a state): `update_market`, `rename_service_region`,
`open_service_region`, `close_service_region`, `replace_coverage`, `reapply_coverage`,
`rename_community`; `create_trade`, `create_skill`, `retire_trade`, `retire_skill`;
`create_policy_version`, `validate_policy_version`, `approve_policy_version`,
`activate_policy_version`, `retire_policy_version`, `abandon_policy_version`; `draft_contact`, `draft_earlier_contact`,
`validate_contact`, `approve_contact`, `activate_contact`, `decline_contact`; `suspend_user`,
`reinstate_user`, `close_user`, `assign_role`, `revoke_role`, `propose_role_assignment`,
`propose_role_revocation`, `approve_role_change`, `decline_role_change`, `reveal_contact_details`;
`reveal_audit_row`; `create_partner`, `grant_entitlement`, `revoke_entitlement`,
`create_integration`, `configure_integration`, `test_integration`, `activate_integration`,
`degrade_integration`, `recover_integration`, `disable_integration`, `register_endpoint`,
`retire_endpoint`, `send_test_delivery`, `rotate_credential`, `resolve_item`; `propose_flag_change`,
`propose_flag_rollback`, `approve_flag_rollout`, `decline_flag_rollout`; `propose_ai_rollout`,
`propose_ai_rollback`, `approve_ai_rollout`, `decline_ai_rollout`, `register_model_version`,
`register_prompt_version`, `register_rule_version`; `create_campaign`, `create_segment`,
`create_campaign_version`, `validate_campaign`, `schedule_campaign`, `start_campaign_run`,
`pause_campaign`, `complete_campaign`; `define_analytics_metric`,
`rebuild_analytics_projection`. Section 15's AI rollout "started" and "rolled
back" are `ai_rollout_changed` with the propose and approve actions; "expanded" has no meaning while
one version set is live per environment.

## Pages hold no data

Every component file under `src/app/` except the root layout is a client component, not async, with
no data import (`src/lib/source-scan.test.ts`). Fixora code writes nothing to browser storage, a
script-readable cookie, a URL, a log or a report, and no vendor SDK is loaded (FIX-SEC-005 Part 2).

## What is deliberately not here

- Every later Management screen (FIX-MGMT-003 onward), each with its own navigation entry and permission.
- Edge access and the live proof (FIX-SEC-005 Part 3); hostnames (OD-W8-13).
- Analytics beyond the redacting reporter (specification section 15 names no event for the shell).
- Design tokens and UI components (`@fixora/design-system`, `@fixora/ui`, client requirements).

## Boundaries

- Business rules and authoritative state live in the backend domains, never here (Architecture
  Constitution sections 16 and 17). Client caches, when they exist, are derived and may be stale.
- This application is a deployable, not a library: `exports` is closed and no workspace package
  may depend on it (`scripts/validate-workspace.mjs`).
- Only public, non-secret configuration may reach the browser bundle.

## Tests

`pnpm --filter @fixora/management-web test` runs the unit, component and contract tests.
`pnpm --filter @fixora/management-web test:e2e` runs `e2e/` (Playwright over `next start` of the built
app; three ports from `MANAGEMENT_E2E_PORT_BASE`, 5850 by default; the provider's backend API and the
API are the shared HTTP stubs of `@fixora/test-utils/staff-session-stubs`, which the app's server
calls; axe on the screens; build first). `e2e/specs/session-transport.spec.ts` proves AC-11 and AC-12
for this app. The stubs
prove this app, not the provider or the API; `apps/api/src/mgmt-admission.integration.test.ts` sends
the same reads to the real pipeline and the real `Authorizer`.
