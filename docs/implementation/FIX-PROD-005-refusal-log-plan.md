# FIX-PROD-005 - The log line of a refused request (short plan)

**Requirement:** `docs/requirements/wave-11/FIX-PROD-005.md`, personal data in logs. **Review tier:** HIGH. The main plan is `FIX-PROD-005-plan.md`.

**Rule.** A log line names only fields the contract knows. A name the caller sent that no operation defines is text a caller chose, so the line counts such names (`unknown_fields`, different names) and never repeats them. The answer to the caller still names each one, as the contract says.

**How.** An application error can carry the list of those names (`unknownFields`, never sent to the caller). `describeError`, which writes every error into a log line, takes them out of `details.fields`. Code that puts a sent name into `details.fields` lists it there as well.

**Rejected.** A list of the fields of each operation, generated from the contract, for the logger to compare with: every change of the contract would change it too.

**Tests.** `apps/api/src/refused-request-log.integration.test.ts` calls every operation of the contract with a made-up field and a made-up query parameter, and compares the exact line for single cases. **Limit:** an operation that refuses for another reason first, such as something that is not found, is not reached by that call.

**Rollback:** revert. Nothing is stored, and no contract, event, migration or setting changes.
