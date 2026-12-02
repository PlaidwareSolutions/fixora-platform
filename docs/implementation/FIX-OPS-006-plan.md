# FIX-OPS-006 - Phase 1 Plan and Implementation Record (Operations: manual actions with recorded input)

**Requirement:** `docs/requirements/wave-8/FIX-OPS-006.md` (Wave 8, unnumbered row before FIX-VS-009, P0; added 2026-12-02 by the decision on G-OPS-002-4). Review tier **HIGH** (staff authority over another domain's records; a migration).
**Decision rule:** the owner's standing rule: every decision below is the recommended option. No founder, legal or commercial value is set.
**Server, contract, migration:** one expand migration (the recorded-input column), three new kinds with their ports, the proposal body and the action view extended, the generated client updated. No new route, permission, event or job.

## 1. Facts verified in the code (base `main` at `4bed50a8`)

- F1: a kind is a `ManualActionKindDeclaration` (`domains/operations/src/domain/state-machines/invariants.ts`): kind, owning domain, operation, target type, duty. Three exist. A kind is usable only where the composition passes its port (`createManualActionPorts`, `apps/api/src/bootstrap.ts`) and the execute route knows its owning permission (`MANUAL_ACTION_OWNING_PERMISSIONS`, `apps/api/src/routes/index.ts`, D-26).
- F2: `operations.manual_actions` (migration 0095) fixes what was proposed through `operations.manual_actions_guard()`; it holds no input beyond kind, target and reason.
- F3: the port call (`ManualActionCall`) carries kind, operation, target, the executor, the reason and the action's `execution_operation_id`. The adapter answers `APPLIED`, or `REFUSED` for a non-retryable 4xx of the owning command; anything else leaves the action `EXECUTING`.
- F4: Fulfillment `assignTechnician(tx, {actor, operationId, requestId, assigneeTechnicianId})` (`dispatch.assign`): from `MANUAL_DISPATCH` only, eligibility checked again, never the caller; it takes no version and no reason.
- F5: Supply `verifyCredential` / `rejectCredential(tx, {actor, operationId, credentialId, body})` (`credential.verify`, `credential.reject`): the body is `{expected_version}` and, for a reject, `reason_code` of `CREDENTIAL_REJECTION_REASONS`; a stale version is the owning `VERSION_CONFLICT`.
- F6: Engagement has no staff command that re-sends a notice. `retryNotificationCommand` is a system step of a `RETRYING` notice, and OD-W7-19 A decided that after `FAILED_FINAL` "nothing moves or resends it". The case kinds have no `CREDENTIAL` subject: a credential case is about a `TECHNICIAN`.

## 2. Decisions

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | The column | `operations.manual_actions.recorded_input jsonb NOT NULL DEFAULT '{}'`, a JSON object of at most 2048 bytes as text, added by an expand migration (next free number on `main`); the guard is replaced so the column can never change after the insert. Existing rows read `{}` | A column per input (a migration per kind); a nullable column (two spellings of "no input") |
| D-2 | The shape | Each declaration gains `input`: a closed map of field name to `uuid` or `version`. The proposal's `input` must hold exactly those fields with values of those types, else it is refused `OPERATIONS_REQUEST_INVALID` naming `input` and nothing is written. The three existing kinds declare no field, so their input is `{}` | A free JSON body checked by the owning domain at execution only (the authorizer would approve something unchecked) |
| D-3 | `DISPATCH_ASSIGN` | Fulfillment `assignTechnician`, target `SERVICE_REQUEST`, input `{assignee_technician_id: uuid}`, duty `STANDARD`, owning key `dispatch.assign`. The request's state at execution is Fulfillment's rule (its refusal is `REJECTED`) | Recording the request's version (the command takes none) |
| D-4 | `CREDENTIAL_VERIFY`, `CREDENTIAL_REJECT` | Supply `verifyCredential` and `rejectCredential`, target `CREDENTIAL`, input `{credential_version: version}` sent as the owning `expected_version`, so a credential that changed since the proposal is Supply's `VERSION_CONFLICT`, a refusal, never a silent re-read. Duty `STANDARD`. The reject's reason is the action's own reason code, checked at proposal against Supply's list (as the takeover's is against Fulfillment's). Owning keys `credential.verify`, `credential.reject` | One kind with a decision field (two owning keys behind one kind breaks D-26's one key per kind) |
| D-5 | The notice re-send | Not built: no owning command exists and OD-W7-19 A forbids a re-send after `FAILED_FINAL`. The recorded alternative of the requirement: a notification-failure case is resolved by a person without an action (the case's note and resolution record what was done outside the platform). Registered as G-OPS-006-1 | A new Engagement command and state edge (reverses a founder decision) |
| D-6 | What the authorizer sees | The action view and history return `recorded_input`; the screen shows it at authorization with the field's label. The audit row of the proposal holds the input (identifiers and a version only) | Showing it only after execution |
| D-7 | The port call | `ManualActionCall` gains `input` (the recorded object, frozen). Each adapter sends exactly it | Adapters reading the action again |
| D-8 | The screen (FIX-OPSW-011) | The propose form shows the kind's fields: a technician identifier for the assign; for the credential kinds the credential identifier (the target, since the case is about the technician) and its version. Values are sent as typed; the server decides | Looking the credential up client-side (no staff read by technician in this screen) |

## 3. Gaps

- **G-OPS-006-1 (owner).** A failed notice cannot be sent again by a person: OD-W7-19 A ends it `FAILED_FINAL` and no command re-sends it. Placeholder: the case is resolved without an action.
- **G-OPS-006-2 (lead).** The credential kinds need the credential's identifier and version, which the case workspace does not read; the person copies them from the credential workbench.
- **G-OPS-006-3 (owner).** The assign and the verify take no reason of their own, so no approved list exists. As built: the assign reuses Fulfillment's dispatch escalation list (server and screen); the verify takes any well-formed code through the API and is not offered on the screen.

## 4. Tests and hand-break plan

- Domain unit: declarations (every input field typed, each kind once), the input rule (missing, extra, wrong type, not an object, too large), the machine carrying the input.
- Integration: the repository round trip and the guard (the column cannot change); `manual-action-commands.integration` (propose with input, a wrong shape writes nothing, the claim's call carries the input); `operations-manual-actions.integration` (each new kind proposed, authorized, executed through the owning command; an owning refusal is `REJECTED` and the record unchanged; an unknown answer stays `EXECUTING`); the D-26 map; the authorization matrix and the FIX-OPS-005 battery rows for the new kinds.
- Client: unit for the form's fields and the recorded input at authorization; browser on the stub.
- Hand breaks: 1. the input rule accepts an extra field; 2. an adapter reads a fresh version instead of the recorded one; 3. the guard lets the column change; 4. a kind without its owning key in the map.

## 5. As built (2026-12-02)

Changes to the decisions above, each found while building:

- **D-2, field names.** A `uuid` field's name ends `_id` and a `version` field's `_version` (`validateKindDeclarations` refuses any other). The audit summary's key rule (FIX-OPS-005 D-10: identifiers, states, versions and closed codes only, by key) then holds for every recorded field without a list of exceptions.
- **D-3, the assign reads the request first.** Fulfillment's `assignTechnician` records its operation against the request before it loads it, so a request it does not hold fails as a database error, which the port reads as an unknown answer (`EXECUTING`). The adapter reads the request first: Fulfillment's `NOT_FOUND` is then a refusal (`REJECTED`). Nothing of the read is sent on.
- **D-3, the assign's reason.** Checked at the proposal against `STAFF_DISPATCH_ESCALATION_REASONS` (G-OPS-006-3).
- **D-6, the audit.** The proposal's audit row holds each recorded field under `input_<name>`.
- **D-8, the screen.** A kind lists the case subject types it is offered on: the assign on a service request's case (the target is the case's subject), the credential kinds on a technician's or a contractor's case (the credential's identifier is typed). The form is one component per kind, so nothing typed or confirmed for one kind is sent with another. The recorded input is shown in the history and in the statement a person confirms at authorization and at execution. The verify is not offered (G-OPS-006-3).
- **The contract.** `recorded_input` is required on the action view; `input` is optional on the proposal. Its values are typed `string | integer` (the response check does not read `oneOf`).

Tests: Operations domain 412 unit and 118 integration; API 1633 unit; `operations-manual-actions-input.integration.test.ts` (22 after the review: verify and reject through Supply's real commands, the changed credential, ten wrong shapes, the assign's reason and refusal, D-26, the guard); the matrix and the earlier manual-action suites unchanged and green; Operations app 582 unit and two new browser tests on the stub.

Not built from section 4: a separate matrix row per new kind. The matrix is by route and actor, and the new kinds use the same three routes; the owning key of a credential kind is proved in the new suite (D-26).

Hand breaks, each caught and reverted:

| # | Break | Caught by |
| --- | --- | --- |
| 1 | The input rule accepts an extra field | `invariants.test.ts` (2 tests) |
| 2 | The reject adapter sends a newer version than the recorded one | the new API suite (2 tests: the reject, the changed credential) |
| 3 | The guard lets `recorded_input` change | `manual-action-repository.integration.test.ts` |
| 4 | A kind without its owning key in the map | `routes` D-26 test and the app's `manual-actions.test.ts` |

## 6. Independent review (HIGH, fresh context, 2026-12-02)

No blocker. Eleven findings; what was done with each:

| # | Severity | Finding | Outcome |
| --- | --- | --- | --- |
| 1 | HIGH | The owning key was negative-tested for one new kind only | Fixed: one refusal test per new kind (holding the three manual-action keys without the owning key). The matrix stays by route and actor: the new kinds add no route |
| 2 | HIGH | The assign never ran through Fulfillment's real command | Fixed. The harness passed the manual-action ports a Fulfillment application with no ports, unlike the bootstrap; it now passes the routed one. Two real refusals in the new suite (eligibility, the executor's own row) and the real success in FIX-VS-004 scenario 5: the case the intake opened, the assign proposed, authorized and executed, the request `ASSIGNED` to the recorded technician |
| 3 | MEDIUM | An owning domain's own-company rule sees the executor only | Test added for the executor (Supply's refusal ends `REJECTED`, the credential unchanged); the proposer and authorizer are G-OPS-006-4 |
| 4 | MEDIUM | The authorizer could not identify a typed target | Fixed: a typed target is shown whole in the history and in the propose, authorize and execute statements |
| 5 | MEDIUM | A transient owning error leaves an assign `EXECUTING` | Registered as G-OPS-006-5 (the safe direction; reconciliation is G-OPS-003-3) |
| 6 | MEDIUM | The verify is not offered on the screen and takes any reason through the API | Stated in the completion record; G-OPS-006-3 |
| 7 | LOW | The assign's pre-read is the household query | Kept: no narrower staff read exists, the result is discarded, requests are never deleted |
| 8 | LOW | The migration validates its check under the table lock | Kept: a small table; the number is rechecked against `main` at merge |
| 9 | LOW | The browser stub checked only the input's field names | Fixed: it checks each value's type as the server does |
| 10 | NIT | The client's uuid pattern is stricter than the server's | Kept: it refuses nothing the platform issues |
| 11 | NIT | The size bound is the database's only | Kept: the closed shape bounds it (at most eight fields of a uuid or an integer) |

