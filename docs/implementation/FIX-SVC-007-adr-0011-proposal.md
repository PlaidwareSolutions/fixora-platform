# FIX-SVC-007 - Proposed ADR-0011 amendment (a refusal record outside the request transaction)

**Status:** proposal for the owner. Not applied: `docs/adr/ADR-0011-cross-domain-call-pattern.md` is unchanged on this branch. The lead opens it as a `needs-owner` pull request. Until it merges, the mechanism below is a recorded deviation from ADR-0011 S3, raised by the independent review of FIX-SVC-007 (pull request #500).

## Why an amendment is needed

ADR-0011 S3 says of the synchronous provider command (Trust & Risk `EvaluatePolicy`): "This provider write is the one sanctioned effect outside the request transaction." FIX-SVC-007 (plan D-5) adds a second one. When `CompleteWork` is refused because the completion conditions are not configured, the request transaction rolls back, so nothing written inside it survives. Service Execution therefore writes one record of the refusal in a transaction of its own, on the decision pool, before the refusal is answered. This is not covered by S3: it is the owning domain's own write, not a cross-domain command, and its id is derived from the HTTP idempotency key, which S3 forbids for the provider command.

## Proposed text (to append to ADR-0011 as a dated amendment)

*Amendment, 2026-11-28 (FIX-SVC-007).* **S3 exception: the record of a refusal.** Besides the provider write of S3, an owning domain may commit exactly one record of a refusal of its own command outside the request transaction, when all of the following hold:

- The record is append only and holds identifiers, closed codes and instants only: no personal detail, no free text, no object key.
- It is written by the owning domain, in its own schema only (T1), in a transaction of its own on the **decision pool** (P1), after the command refused and before the refusal is answered. It is never written in the request transaction, which rolls back.
- It is idempotent per attempt: its id is derived from the actor, the subject and the attempt key, which is the HTTP idempotency key when the route has one (a retry of the same request records once) or the command's operation id otherwise. The key is never stored. Unlike the provider command of S3, the attempt here is the client's request, because the record describes that request's refusal; it decides nothing.
- It never changes the answer: the refusal is rethrown unchanged, and a record that cannot be written (no database composed, a pool timeout, a failed statement) is logged at error level for a person and the same refusal is answered. A refusal still refuses.
- It holds no foreign key into the subject's table. It must commit whatever the request transaction holds and whatever happens to that transaction afterwards, and must never block or be blocked by the request.
- Its retention class is registered (deferred until a period is named), and its staff read is a declared, audited query.

The first and only use is Service Execution's `service.refused_completions` (FIX-SVC-007 plan D-4 to D-7): a `CompleteWork` refused with `SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED`. Any further use needs its own dated note here.

## Tests that hold the exception

- `domains/service-execution/src/application/commands/refused-completion.test.ts`: the record is written once in a transaction of its own; the same error is rethrown; a failed write is logged and the answer is unchanged; the id follows the attempt key.
- `domains/service-execution/src/application/commands/exception-records.integration.test.ts`: on PostgreSQL, each refusal leaves exactly one record and nothing else; a record written in the request transaction is lost (break-by-hand B10).
- `apps/api/src/service-completion-policy.integration.test.ts`: over HTTP, one record per `Idempotency-Key`.
