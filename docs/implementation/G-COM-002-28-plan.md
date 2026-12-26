# G-COM-002-28: a second, different customer record or company account is never forgotten (plan)

**Status:** built on its branch, not merged.
**Register:** G-COM-002-28 (blocks live keys). **Follows:** ADR-0019 PC-4 and PC-9, `G-COM-002-9-plan.md`, `G-COM-002-13-plan.md`.
**Review tier:** HIGH (payments). Test money only. No deployed service composes a payment provider.

## 1. The gap in one example

The provider's answer about Ana's customer record is lost. Staff find record A and confirm it. Then the late answer arrives and names record B. Fixora compared the two and told a person in a later step. If the server stopped in between, nothing was left of B.

Four more ways to the same loss were found, for a customer record and for a company's account; the first three with the first failing tests, the fourth in the review of #925:

1. **The first answer arrives while the same request is on its way again.** It was not compared at all, so B was forgotten without any stop.
2. **Staff confirm record A while the request is answered with B, and the server stops before they are told.** Confirming again then stored B, and A was forgotten.
3. **The answer names a record that another request holds, and the server stops.** Somebody was told only if the homeowner or the staff member asked again.
4. **Staff saw record A, and the request is answered with B before they confirm, or while Fixora reads the list for them.** The confirmation then answered "recorded", "taken", "several" or "resolved", and A was forgotten. No stop was needed.

## 2. Decisions

Each is the recommended option taken under the part-owner's standing instruction.

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| R-1 | **Where it is kept** | `platform.payment_call_answers`, which G-COM-002-13 made for money calls. It takes any call, so **no migration** | A table of its own: one more thing to keep, with the same columns |
| R-2 | **What is kept** | Only a reference that the call's record does not show, in the transaction that saw it | Every answer: the ordinary one is on the call's record already |
| R-3 | **When it is a difference** | It contradicted the call when it was saved, or the call is settled with another reference since | Only the first: an answer that comes while the request is on its way again has nothing to differ from yet |
| R-4 | **Which attempt counts** | Every one: each may have made a record of its own | Only the latest, as for money |
| R-5 | **A record staff found, that lost against an answer** | Kept too, under the number after the last attempt. A settled call is never sent again, so no attempt has that number | Leaving it in the command's memory |
| R-6 | **Who tells a person after a stop** | `ReconcilePayments` (every five minutes), in its first step, ten minutes after the answer was saved, with the existing item `PROVIDER_ANSWER_CONFLICT` | A new job, or a new kind of item |
| R-7 | **When it counts as dealt with** | The mark is set in the transaction that opens the item, under the request's lock | After it: a stop in between opens a second item |
| R-8 | **Storing while a difference is saved** | Refused to staff: a confirmation or a repeat gets `CONFLICT` and stores nothing. The server whose own answer settled the call still stores that answer, as it did before; the party can go on, and the person is told as well | Storing what staff confirm and telling them later: that would choose between the two |
| R-9 | **Confirming what was seen after the request was answered** | The provider's list is read again, and every record that differs from the answer is kept. Also when the answer is stored already and the request has ended; then nothing else is done. When the list cannot be read, the answer is `UNREADABLE` and nothing changes | Comparing the time that was shown: two records can carry the same second |
| R-10 | **A late refusal after staff confirmed a record** | No difference: it names no second record. Before, an item opened, but only when no server stopped | An item that says "two different ones" |
| R-11 | **A new setup address while a second account is kept** | Refused (`COMMERCE_PAYEE_ONBOARDING_HELD`), also before the item is open | Handing out an address of an account that may be the wrong one |

Nothing is chosen between two records, nothing is removed at the provider, and the job sends nothing. What was stored before the second answer came stays stored.

## 3. If something fails

- **The item cannot be opened:** the run counts `answer_failed` and is `partial`, and the next run tries again. There is no hand-over after an hour, as for money: telling a person is all there is to do.
- **The job, a person and the slow server at the same moment:** all take the request's lock. One item, one mark. A person who closed the item is not told again, unless yet another record is answered.

## 4. Tests

`record-conflict.integration.test.ts` (Commerce), each for a customer record and for a company's account: the example; the three ways of section 1; the same record answered twice; the job before the slow server; two runs that read the same list; the job waiting for a person's work on the request; the slow server and two runs of the job at the same moment; an item that cannot be opened. Against the code before this change 16 of the first 18 failed; the other two are the control, that the same record answered twice tells nobody. The cases of the review were added the same way: 15 failed first.

`record-answers.integration.test.ts` (payments): kept with the completion or not at all; nothing kept for an ordinary answer; the two orders; an earlier attempt after a later one; two people at once; pages; wrong input.

**Broken by hand, 22 rules, all caught and restored.** Four were missed at first and got a test of their own: a found record kept twice; a repeated request that does not hear of the difference; the job not reading again under the lock; the job not taking the lock. The rules: what is kept, and what is not (seven ways); when it is a difference (three); the replay; the check before storing (four ways); the mark; a closed item opened again (two); the job (four ways). After the review 12 more were broken: reading the list again (eight), the refusal, the ended request (two), and the setup address.

## 5. Limits

- **Looking keeps nothing.** If staff saw a record and the request was answered with another, the two are compared only when they confirm what they saw. If they look again, read "answered" and confirm that, or close the item by hand, nobody is told.
- **A kept first answer is not shown.** When the first answer arrives during a repeat and the repeat is lost too, Fixora holds a record that no page names, and looking can say `NONE`. Showing it needs a new answer of the command and a change of the page.
- **More requests stay held.** When the first answer arrives during a repeat and the repeat names another record, neither is stored, and staff have no way out (G-COM-002-9). Before, the second was stored and the first forgotten.

- **An answer that never reached the database.** If the server stops after the provider answered and before Fixora saved that answer, Fixora cannot know what it named. When the call was settled meanwhile with a record that staff confirmed, a second record is then visible at the provider only. Closing this needs a search at the provider after every such confirmation; not built.
- **Differences from before this release** were stored nowhere and cannot be found again.
- **A conflict still has no way out** while neither record is stored (G-COM-002-9): no command says which one is right, so an engineer must.
- **The job's silence raises no alert yet** (OD-DATA-007-01), as for G-COM-002-13.
- The comment on the table in the database still says "of a money call"; a later migration can correct it. A kept first answer that proves to be the same record is never marked, which is harmless.
- The item does not show the two references; staff compare at the provider, by the request's id.

## 6. Rollout with mixed versions

No migration, no new kind of item, no new event version, so no order is required. **Better the worker first, then the API:** a difference saved by a new API waits for a new worker; an old worker ignores it and harms nothing. An old API still loses a difference as before, until it is gone. In one narrow case a person is told twice: an old API tells them, knows no mark, and they close the item before the new worker runs. Nothing is sent. **Way back:** the old release ignores the kept rows.
