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

## 4. Tests and hand-break plan

- Domain unit: declarations (every input field typed, each kind once), the input rule (missing, extra, wrong type, not an object, too large), the machine carrying the input.
- Integration: the repository round trip and the guard (the column cannot change); `manual-action-commands.integration` (propose with input, a wrong shape writes nothing, the claim's call carries the input); `operations-manual-actions.integration` (each new kind proposed, authorized, executed through the owning command; an owning refusal is `REJECTED` and the record unchanged; an unknown answer stays `EXECUTING`); the D-26 map; the authorization matrix and the FIX-OPS-005 battery rows for the new kinds.
- Client: unit for the form's fields and the recorded input at authorization; browser on the stub.
- Hand breaks: 1. the input rule accepts an extra field; 2. an adapter reads a fresh version instead of the recorded one; 3. the guard lets the column change; 4. a kind without its owning key in the map.
