# FIX-COM-005 - Implementation Record (Commerce: authorization, policy, audit and failure tests)

**Requirement:** `docs/requirements/wave-6/FIX-COM-005.md` (Wave 6, sequence 09 of 15, P0; owner `commerce`), including its hand-offs from FIX-COM-003 (D-14, review m4: who captures, refunds and releases) and FIX-COM-006 (third review Maj4: who may confirm).
**Review tier:** **HIGH** (operating model section 13.3: authorization, audit and money).
**Branch / worktree:** `local/com005`, `/home/claude/wt-com005`, from `origin/main` at `8e206844`. Committed locally, not pushed.
**A proving requirement** (the FIX-FUL-005 and FIX-SVC-005 shape): the deliverable is test evidence. No route, event, permission, screen or migration is added. A source change is made only where a test finds a real defect; each is listed in section 6 with its reason.
**Decision rule:** the owner's standing rule (take the recommended option on process and mechanics); every decision below is the recommended option, marked **lead-adopted**. None sets a founder, legal or commercial value. Fixture policy values are test data only (as in the FIX-COM-002 suites). OD-W6-05, 06, 07, 13, 17, OD-COM-002-03 and OD-COM-003-03 stay open and fail closed.
**Binding:** Commerce Domain Specification sections 7, 13 to 17, 20 and 22 with their dated amendments (FIX-COM-001 to FIX-COM-004 Part 3); Architecture Constitution sections 15 and 23; ADR-0012 (roles; R15 no household role pays; the 2026-11-30 note: `ops_agent` holds no money key), ADR-0014 (two factors; a sign-in within 15 minutes for a power action), ADR-0019 (PC-4, PC-5, PC-5a option B, PC-7, PC-9); founder round 18 OD-W6-08 option A (a named engineer's audited staff actions, two factors within 15 minutes, a reason, an audit row; nobody force-sets a state); FIX-FUL-005 and FIX-SVC-005 (the house pattern).

> **Sections 0 to 10, Part 2a and Part 2b (finished).** Moved unchanged to the archive on 2026-12-30, each under its own name:

- [0. Deviation from the stated precondition (lead scope decision, recorded)](FIX-COM-005-plan-archive.md#0-deviation-from-the-stated-precondition-lead-scope-decision-recorded)
- [1. Check before building (facts read at `8e206844`)](FIX-COM-005-plan-archive.md#1-check-before-building-facts-read-at-8e206844)
- [2. Decisions](FIX-COM-005-plan-archive.md#2-decisions)
- [3. Matrix inventory (HTTP, real `Authorizer`)](FIX-COM-005-plan-archive.md#3-matrix-inventory-http-real-authorizer)
- [4. Coverage: requirement case to test (existing or new)](FIX-COM-005-plan-archive.md#4-coverage-requirement-case-to-test-existing-or-new)
- [5. Acceptance criteria mapped to tests](FIX-COM-005-plan-archive.md#5-acceptance-criteria-mapped-to-tests)
- [6. Findings and the small fixes the tests force](FIX-COM-005-plan-archive.md#6-findings-and-the-small-fixes-the-tests-force)
- [7. Break-by-hand table](FIX-COM-005-plan-archive.md#7-break-by-hand-table)
- [8. Open items registered](FIX-COM-005-plan-archive.md#8-open-items-registered)
- [9. Completion record (Part 1)](FIX-COM-005-plan-archive.md#9-completion-record-part-1)
- [10. Review round 1 (independent HIGH review: APPROVED with findings; all six fixed)](FIX-COM-005-plan-archive.md#10-review-round-1-independent-high-review-approved-with-findings-all-six-fixed)
- [Part 2a: the payout cases that are now built (2026-12-02)](FIX-COM-005-plan-archive.md#part-2a-the-payout-cases-that-are-now-built-2026-12-02)
- [P2-1. What changed since Part 1](FIX-COM-005-plan-archive.md#p2-1-what-changed-since-part-1)
- [P2-2. Coverage: case to test](FIX-COM-005-plan-archive.md#p2-2-coverage-case-to-test)
- [P2-3. Still Part 2 (blocked)](FIX-COM-005-plan-archive.md#p2-3-still-part-2-blocked)
- [Part 2b (2026-12-24): disputes](FIX-COM-005-plan-archive.md#part-2b-2026-12-24-disputes)
- [P2b-1. Scope](FIX-COM-005-plan-archive.md#p2b-1-scope)
- [P2b-2. Coverage: case to test](FIX-COM-005-plan-archive.md#p2b-2-coverage-case-to-test)
- [P2b-3. Key rules broken by hand](FIX-COM-005-plan-archive.md#p2b-3-key-rules-broken-by-hand)
- [P2b-4. Two simultaneous reports usually deadlock (G-COM-005-3)](FIX-COM-005-plan-archive.md#p2b-4-two-simultaneous-reports-usually-deadlock-g-com-005-3)
- [P2b-5. Why FIX-COM-005 is not DONE](FIX-COM-005-plan-archive.md#p2b-5-why-fix-com-005-is-not-done)

# Completion evidence (2026-12-25)

**Closed for test money only, with two boxes not met (2026-12-30).** This part lists the proof of each of the 7 acceptance boxes. **5 are ticked. 2 are not met and stay open** (2 and 4): an owner accepted that for test money (`docs/01-business/founder-decisions/owner-decision-2026-12-30-payment-safety-closed-for-test-money.md`). The cases are in "What is not met" below. The history of this reading: Boxes 2 and 4 were read again from the code on 2026-12-25, at `main` `ca8906cba` (#858 and #863 included; joined since with `2a9f95abd`, which changes no Commerce rule, and with `5f62fca9a`, whose #898 only holds a payout back in more cases; and with `c90e55dd0`, which brings #826 and #850: their rows below were checked against it; then with #900, #905 and #927, on `main` since, and with #869, which must merge before this reading does; and on 2026-12-27 with `1c49cef4d`, whose only change of a Commerce rule is #925 (G-COM-002-28): it keeps a second customer record or company account and tells a person, and sends no money); the others were read at `dcf42524a` and for each change since. An earlier version said that 6 were ticked while the requirement's file had 4: box 7 was proven and not ticked there, and box 2 is open for the reason below.

File keys are those of sections 4 and P2-2, plus **D** `dispute-facts.integration`, **RR** `report-races.integration`, **CR** `capture-retry.integration`, **UH** `untaken-hold.integration`, **UI** `unmatched-items.integration`, **WE** `apps/worker/src/commerce-events.integration`, **CL** `closed-charge.integration`, **CF** `closed-refund.integration`, **RF** `refund-retry.integration`, **RA** `refund-always-sent.integration`, **WH** `wrong-hold.integration`, **SR** `second-request.integration`, **CU** `customer-record.integration`, **PA** `payee-account.integration`, **HR** `hold-release.integration`, **KH** `kept-holds.integration`, **RC** `refund-checks.integration`, **RS** `refund-shown.integration`, **NT** `not-taken.integration`, **RO** `refund-outside.integration`, **FF** `refund-failed.integration` and **DU** `refund-duplicates.integration`.

**Checks of this reading:** in pull request #781, on its exact head. Earlier runs follow.

**Run at `bdb0326b4`:** the Commerce database suite (728), the API access matrix, Commerce routes and payout reads (42), the worker's Commerce events and jobs (32) and the Commerce unit tests (728). All passed. At `dcf42524a`, 10 rules were broken by hand once more, for the boxes and routes that are new since the last read: the permission of the two newest routes, a decline that is not proven, the close of a stuck payout's alert, two audited reasons, who may confirm on payments and payouts, and the confirmer in the audit row on both ways to confirm a payout. Every one was caught, and each was restored. Two more, for a charge whose answer is unknown: when the first answer is treated as "still waiting", PF "D-8 capture x UNKNOWN" fails. When a later look at the same unclear charge is, nothing failed at first; the same test now checks that the second look still says "unknown" and names the open alert, for every kind of call.

| # | Box | State | Proof, and what is missing |
| --- | --- | --- | --- |
| 1 | The matrix passes for every route | **Ticked** | M: "the inventory" holds the rows equal to the 50 routes, with permission, method and sign-in rule. One test per route runs all 16 kinds of caller: each refusal has its expected status and code, every 403 is the same byte for byte as a stranger's answer about an unknown payment, and nothing is written. A pull request that adds a route must add its row, or the inventory fails. The payout rows use a real payout, so allowed staff get a real answer, and a member of the paid company is refused on it. The same refusal is proven at the command (P "a member of the payee company cannot release its own payout"; P "Part 10", "refusals") |
| 2 | No second authorization, capture, refund or payout | **Not met,** accepted by an owner for test money (2026-12-30) | A second hold, refund or payout is still possible in the cases of "What is not met" below. Fixora asks for no second charge while the first may have worked (scripted provider; the run at the provider is Z-66). What is proven: every pair of the table "Box 2: rules that can meet", and: a second payout by a retry pressed before the first call has answered (G-COM-002-19, #837): P "a failure is reported while the call has not answered ...: no second payout is asked for or sent", and P "a lost call that was sent twice stays undecided". A second payout after an answer that contradicts a report was lost in a stop (G-COM-002-13 b, #815): P "a failure is reported while the repeat is out, and its answer "it was made" is saved but nobody is told: no retry, then one item from the sweep". A second hold, raise or refund while the first may still succeed is refused, at the request and again before the send (#803): `second-request.integration`, for each of the three. A charge: CR "at most one successful capture, in every order", with two staff at once and the send that races a report. Races: CC (two creations, two authorizations, two advances); PF "D-9" (two raises, two captures, two refunds, two releases); PCR "two replicas reading one capture at once"; P "two staff retrying at once"; RR for reports. Replays: AR "authorizePayment ... once per key" and "review round 2, D"; C and P "FIX-COM-004 Part 4" (a refund and a release replayed after their key was deleted); PF "D-8" (the replay path calls nothing). Over HTTP, a repeat with the same key answers the same and calls the provider once: AR "authorizePayment ... once per key" and AR "capture, refund, release and retry" |
| 3 | An unknown outcome is never success | **Ticked** | API: M "D-11 over HTTP" (the payer and staff read `AUTHORIZATION_PENDING` until a person confirms). Events and audit: PF "D-8", the unknown and invalid cells of raise, capture and refund, and the invalid cells of authorize and release: no success state, fact or audit row. The unknown answer of authorize: C "leaves the payment pending with one reconciliation item" and E "an unclear outcome". Of release: P "an unknown outcome opens one item". Of a second try of a charge: CR "an unknown second answer stops any third try". Disputes: D "a report the provider does not confirm opens and closes nothing" |
| 4 | Each exception kind is resolved through commands only | **Not met,** accepted by an owner for test money (2026-12-30) | "Box 4" below names the command and the test of each kind, and the cases that no command ends |
| 5 | No card number, credential or provider secret in a log, event or audit row (a scan test) | **Ticked** | M "D-12" scans the audit rows and events of payments, and the API's log lines, for the test payment method, customer, payment and dispute references, for any run of 13 to 19 digits and for the shapes of a provider key and client secret. WE "FIX-COM-005 D-12: no audit row, event or worker log line of a payment or a payout holds a card number, a key or a provider reference" scans every audit row and event in its database, payouts and the item of an unmatched refund included, and every worker log line, after a provider error that carries such values. Also proven: `reason-text.test` (a reason with a card number is refused); `payment-entry.integration` and `payee-onboarding.integration` (no reference in their audit rows); UI "lists the item with neither a payment nor a payout" (nor in the row of its close); WE (every published event is valid against its closed schema). The payment jobs in WE run with the scripted provider: a hold read after a lost answer, a payout created and evaluated |
| 6 | Staff with the money sign-in capture, refund and release (hand-off FIX-COM-003) | **Ticked** | M, rows `capturePaymentV2`, `retryDeclinedCapture`, `refundPayment`, `releasePayout` and `retryFailedPayout`: one factor, a session that is too old and a sign-in of 20 minutes ago are each refused, and so are the payer, the company's administrator and `ops_agent`; nothing is written. **The second person:** for a disputed payout, D "G-COM-005-4: two people"; for a charge after a doubt, CR "OD-COM-002-05" |
| 7 | Who may confirm (hand-off FIX-COM-006) | **Ticked** | Refusals: M "D-11 over HTTP" and the rows `reconcilePayment` and `reconcilePayout`; R and PW (the payer and a member of the payee company may not confirm); P "who may ask, and when" and P "Part 8" (the same for payouts). The payment's audit row holds `confirmed_by_user_id` (M, R, PF, PW), and so does a payout's, on both ways to confirm (P). The box also names a transition record: `confirmedByUserId` lives there in memory only. The lead ruled on 2026-12-24 that the audit row is the durable record of who confirmed; the ruling is on `main` with #768, `docs/implementation/FIX-COM-002-plan.md`, row 24 of its evidence table. Nothing has to be built. The later confirmations bring their own refusals: CF "never the payer and never a member of the company being paid", CL the same, WH "never the payer, never a member of the company: neither may ask or confirm", P "never the payer or the payee company, only the read the person saw, only the version they saw". Who may ask for a check of the disputes: D "who may ask: never the payer or a member of the paid company; only for a disputed payment, at its version, with a reason", and the row `checkPaymentDisputes` of M |

## Box 2: rules that can meet

Since the box was first read, #795, #811, #814, #821, #823, #836, #858, #869, #877, #888, #900 and #905 each added a way to send money, or to let more money go out. This is every pair that can meet, with one test each. #826 adds no way to send money by itself: its check only lets the release rule pass, and one payout goes out (D "one payout is sent after a check, and a second release is refused"). #900 only stops sends, and #927 only tells people. The three marked **new** were missing and are added here; each was seen to fail with its rule taken out.

| Two rules that meet | Test |
| --- | --- |
| A second try of a charge, and a charge that was made after all | CL "a second try pressed while the provider was being asked: the send is stopped"; CL "once the record showed the charge, no second try is asked or sent, whatever a later read says" |
| Recording that charge, and a report of it | CL "a confirmation and a report of the same charge: recorded once, in either order" |
| A second try of a refund, and a new refund | RF "a new refund for the freed amount and the retry never take more than was charged" |
| A second try of a refund, and the first one paid after all | RF "a report that it was paid, committed after the retry was asked: the new refund is not sent"; CF "sent again already: the read of the first one stops the second before the send, and the first is recorded" |
| A refund asked anew (G-COM-002-23), and the first one paid after all | CF "one of 100.00 that staff asked for before is not sent once the first is recorded" |
| Any further refund beside an earlier one that is not recorded as paid (G-COM-005-13, 2026-12-29) | RC, all of `refund-checks.integration.test.ts`; over HTTP with a provider that counts the money: payment outage drills 17, 18 and 19 |
| Reading a refund that waits, and its send (2026-12-29) | RC "a READ never sends it, however often; SEND_AGAIN sends the same request once" |
| Recording a refund that was paid after all, and a new refund | **new:** CF "a confirmation and a new refund of everything that was free before: never more than was charged" |
| Withdrawing a refund, and its send | RF "a withdraw racing the send that Fixora stops: either order ends with nothing sent and nothing counted twice"; RF "the send holds the request first: the withdraw waits and is refused, the refund is sent once" |
| Withdrawing the second refund, and sending the first one again | **new:** RF "the second one withdrawn, or being withdrawn: the first, reported as paid, is not sent again either" |
| Ending a wrong hold, and a new card | **new:** WH "a confirmation and a new card at once: a new hold is asked for only once the wrong one ended" |
| Ending a wrong hold or holding a new card, and a dispute of that hold | WH "G-COM-005-27: a dispute names the hold %s (own answer lost: %s): the payment cannot end, no new card, and its alert stays"; WH "G-COM-005-27: the dispute comes after the new card was entered and before it is sent: nothing is held" |
| A payout sent again under its own id, and one started again | P "started again, then the provider is too busy: the new request may only be sent again under its own id, and one payout goes out"; P "too busy, sent again under the same id, then refused: the first send may have arrived, so it is not started again" |
| A payout started again, and the old send | P "the old request is just being claimed when Fixora withholds it and staff start again: the old send is stopped, one payout goes out" |
| A payout read as failed, and then retried or started again | P "confirmed failed, then the retry is refused: another person may start it again, until a report says it was paid"; P "confirmed failed, then a report says it was paid: a person is told and nothing is sent again" |
| A payout retried after every attempt was answered and it was reported failed (#869), and any report about it | P "G-COM-005-19: too busy, the repeat is %s, then every order of up to three reports: no retry while an identified payout may have been paid"; P "G-COM-005-19, G-COM-002-20: a "paid" report about %s, still being saved while the allowed retry is claimed: nothing is sent"; for two payouts named for one request (2026-12-27), P "G-COM-005-19: every payout named for the request needs its own failure report" (eight tests: at the button, before the send and in the claim) |
| That payout started again, and any report about it | P "G-COM-005-19: %s, reported failed, the retry refused, then every order of up to three reports: started again only when every attempt answered and all failed" |
| A refund asked for again after a refusal that was also reported as declined (#905), and a report that the first was paid | RA "%s, "declined", asked again, then "paid": nothing is sent"; RA "the report and the second send at the same moment, many times: sent exactly once" |
| A raise, a charge or a refund the provider did not take, and the time (2026-12-28) | `repeat-window.integration`: each of the three just inside and just after the 23 hours, and a second try that does not start the time again |
| A payment that ended without a charge, and news that its hold was charged after all (2026-12-28) | `ended-charge.integration`: before a new card, before the new charge, and between the button and the claim |
| A refund, and a dispute reported before it goes out (#900) | D "the report is being recorded while the refund is about to be sent: the send waits and is stopped" |
| Two decisions about one kept hold, and two confirmations (#1075) | KH "two staff at once: one decision"; KH "two proposals, two confirmations, and a confirmation against its withdrawal at the same moment: one each" |
| A decided charge, and work that is completed in the same moment (#1075) | KH "the work is completed while the proposal waits: the ordinary charge wins and the proposal ends"; KH "%s between the confirmation and the send: nothing is sent, the hold stands and the decision ended" |
| A decided charge whose answer is lost, and any other decision | KH "a lost answer: unknown, read, confirmed by a person; never sent twice, and no other decision meanwhile" |
| A release answered with "it was charged", and the ordinary charge | KH "the work was completed meanwhile: the release is not taken back, so nobody charges the hold a second time" |
| A false report that was set aside, and a later true one | KH "a report after the read refuses the confirmation, and one after the confirmation refuses the card again" |
| A request that two people ended because it never arrived, and that arrived after all (G-COM-002-16) | NT "the hold was made after all: a person is told, and no other card is held"; NT "the card was charged after all: it is not charged again"; NT "the refund was paid after all: no other one goes out, and it can still be recorded" |
| Closing the alert about a refund, and the send of the second one | DU "report, closing and send together, many times: never sent after the report" |
| A refund written down as given back another way, and a refund to the card (G-COM-005-40) | RO "a record and a refund at once: one of them is refused"; RO "a record that came in between: the refund that was asked for is not sent, and nobody can press it through" |
| A refund made by hand and recorded, taken back, and one sent in its place (G-COM-005-42) | RC "two confirmations, reports and the regular check at once: taken back once, and owed once"; RC "after it is taken back %s goes out, once, and is paid"; RO "G-COM-005-42: a part was given back another way, one made by hand covered the rest and failed: exactly the rest is owed again, and only that can be written down" |
| A refund that failed after it was recorded as paid, and one sent in its place (G-COM-005-37) | FF "two staff confirm at once: it is taken back once, with one record and one item"; FF "paid after all beside its replacement: together never above the charge, and a person has it" |
| Two people checking a charge whose amount differs, which sets up the payout | PCR "two people at once: one fee and one payout, whichever read decides first" |
| Freeing the hold of an ended job (#910, #912), and a charge of it | HR "at the same moment, round %i: one wins, the other is refused"; HR "the charge first: no release is asked for"; HR "a charge sent twice and refused the second time: the first may have taken money, so no release" |
| That release, and a report that the hold was charged | HR "a report still being saved when the release is about to be sent: nothing is freed"; HR "reported gone while a report of a charge is there too: it stays with a person" |
| That release, asked for or sent more than once | HR "two at the same moment ask for one release"; HR "the news and two workers at the same moment free the hold once"; HR "two workers at once send it once" |
| That release, and the job that goes on or is completed after all | HR "the work is completed while the two reads run: nothing is sent"; HR "taken back while another worker is about to claim it: nothing is sent" |
| A freed hold, and whatever would use it again | HR "once freed: no charge, raise, new hold or new payment; a late report of a charge reaches a person" |
| A new hold in place of the earlier one (ADR-0023), and a second request for it | RH "two requests at once: one is recorded, and one hold is made"; RH "the answer was lost: nothing more is asked or charged; what the provider shows is confirmed"; RH "a raise that is not decided stands in the way of a new hold, also with another card" |
| Both holds of that payment, and its one charge | RH "the new hold first, then the earlier one is freed, and only the new one is charged, once"; RH "RH-14: the provider says that the earlier hold was charged: the new one is not, and the item stays"; RH "RH-14: a charge of the earlier hold is reported after the ask to charge: it is not sent" |
| A new hold, and news of the earlier one before it is sent | RH "%s of a charge between the question and the send: no second hold, and a person has it"; RH "a dispute waits for the payment, so no new hold passes it unseen" |
| Both holds, and a job that ends | RH "RH-15: the job ends while both holds stand: both are freed, with no charge" |
| A payout sent again by a third person (G-COM-005-23), and a second press or the releaser | P "two people at once: one repeat, one send"; P "G-COM-005-23: the releaser closed a dispute item: the view offers it, the releaser stays refused, a third person sends it once" |
| That send, and the releaser who judges something after the press | P "G-COM-005-23: the releaser judges again after the press: nothing goes out until somebody presses again"; P "the releaser's transaction began before the press and judges after it: nothing goes out" |
| A lost answer to a hold that is found later, and a second hold named for the same request (G-COM-005-51) | FA "%s: one person cannot confirm it, and a way for two is offered"; FA "authorize: no new card until two people settled every named hold" |
| A new hold that was declined, and a later report that it was made (G-COM-005-59) | RH "while the item is open: one alert of its own, no other card, no charge; two people end it, and the payment goes on"; FA "G-COM-005-59: a new hold is declined while its item is open as %s, and then reported as made: an alert of its own, and nothing more is held" |
| A request for a hold that is decided, and another hold reported under its number (G-COM-005-60) | FA "%s, declined: one alert, no other hold until two people closed it"; FA "%s, made: one alert, and nothing is charged until two people closed it"; EC "G-COM-005-60: a second hold of the applied request, told of after the end: an alert on the payment at once, and no new card until two people closed it" |
| A payout, and a dispute that matches no payment (G-COM-005-7) | D "reported between the release and the send: nothing is sent; once a person looked, the payout is started again and paid once"; D "a report being saved while the send is claimed: the claim waits for it and sends nothing" |
| Two payouts of a company, when it is not clear whose a payout at the provider is (G-COM-005-56) | P "two reports and two sends at the same moment: nobody waits for the other for ever"; P "asked for again before the other answer came: the send is stopped"; P "nobody’s data says whose it is, and two are confirmed at the same moment: one takes it, the other one is refused with a reason" |

HR = `hold-release.integration`, RH = `replacement-hold.integration`. FA = `found-answer.integration`, EC = `ended-charge.integration`. The rows of HR and RH and the two after them were added on 2026-12-30, the last five on 2026-12-31; every test they name was there before.

**Why the box stays open.** Not for the pairs above, but for the cases of "What is not met". Two points of the first reading are closed:

1. **No time limit (G-COM-005-25).** A raise, a charge or a refund that the provider said it did not take can be sent again by a staff `READ` without a time limit (**G-COM-005-25**, reproduced in the review of #863). It goes out under the same id, but the provider treats an id as the same request for 24 hours only. If the first one did arrive, a second refund can be paid. A payout, a customer record and an account already have a limit of 23 hours for this very reason. **Built 2026-12-28** (part "Four gaps of box 2 and box 4" below): the same limit for these three requests, checked in the claim.
2. ~~A dispute is not read as a charge (G-COM-005-27).~~ Built with H-10, below: a dispute that names the wrong hold counts as a report that it was charged, so the payment cannot end and no new card is held.

**Read as written (2026-12-29).** The box says "no retry, replay or concurrent request", without an exception, so it stays open until every point is closed or the owner says otherwise. Refunds: point 5 of G-COM-005-13 and the send of the third case of G-COM-002-29 are built for test money (last part of this file); the end of such a refund (Z-88) is built for test money too. The sandbox run (Z-63) and the owner's answer on Z-88 are still needed and block live keys. **In plain words: the refund part of box 2 is not met by this change alone. It also needs Z-63 (the sandbox run), Z-88 and G-COM-002-16.** Raises and charges that wait: G-COM-002-16. G-COM-002-26 is not a second refund by Fixora; it blocks live keys too.

**What is not met (2026-12-30).** Accepted by an owner for test money only, the two card hold rows with the words of 2026-12-31. Each stays on the "before live keys" list.

| Area | Register | What is still possible |
| --- | --- | --- |
| Card holds | ADR-0023, G-COM-005-24, G-HO-013-H5-1 | Two holds on one card for a time: by design while a new one takes the place of an earlier one, or when the first is made late. Fixora asks to charge one of them only. When a second hold is there already and only then the first one is reported as made, staff get an alert, and the charge of the second one is not stopped: `second-request.integration` "the card is held twice after a person allowed it: a late conflict about the first does not stop the charge" |
| Card holds | G-COM-005-60, the rest (Z-127) | Another hold is reported in the moment between the saved answer and its use, and the process stops there. Staff are told by a later item only, and until then the charge does not wait |
| Refunds | G-COM-005-13, point 1 (Z-63) | The provider pays a refund that it had declined, after the money went back in another way or with another refund. The customer can then have more than they paid; staff are told |
| Payouts | G-COM-002-20 | A payout that was reported failed is reported paid after it was sent again. A payout that the provider made and never told of is found by a daily comparison with its list, for 35 days after the last request (PL-1 of `FIX-COM-005-alerts-plan.md`): that finds it afterwards and does not prevent it. When one company can never be read, a second one that starts to fail has a record of its own (G-COM-005-55, built 2027-01-01) |

Whether the run at the provider (Z-63) and the owner's answer about giving up a refund (Z-88) belong to this box had two answers in this file. It no longer has to be settled for test money: the box is not met either way, and both stay on the list.

**What Fixora does in the cases that are not met.** It stops the next payment, and staff see an alert. Two cases are excepted, and the owner named both: a card hold that runs out before anybody charges it (G-COM-006-1), and a refund that is unclear while no payment to the company waits. **An owner accepted two further cases on 2026-12-31, for test money only:** another card hold for the same job turns out to be there as well, and the one charge can still go through, with an alert that sometimes comes only later; and the amount still owed to a customer can show wrong, without an alert (G-COM-005-38, -49, -50). The decision record says what is covered (`docs/01-business/founder-decisions/owner-decision-2026-12-30-payment-safety-closed-for-test-money.md`).

**Open beside the boxes, before live keys.** In rare mixes of refunds that failed, the amount that is still owed can read wrong, and no alert says so (G-COM-005-38, -49, -50). Fixora sends nothing by itself then, and refuses to ask for more than the charge, as far as it knows at that moment. No box promises otherwise.

## Box 4: the endings of each kind of exception

**What the box says.** Primary Flow step 3 names five exceptions: "unknown payment, reconciliation mismatch, failed payout, dispute, refund request". Each is "resolved through Commerce commands by the named person, audited, with staff two factors and a sign-in within 15 minutes". The lead ruled on 2026-12-24 that "each exception kind" covers every kind, and that the way out is built, not narrowed.

**The line of this box.** This is the engineering lead's reading of the acceptance box (2026-12-25): a recommended option taken under the part-owner's standing instruction of 2026-12-24, not a separate answer; the part-owner may overrule it.

- A command is needed wherever the record, Fixora's or the provider's own, says clearly what happened.
- Where nobody can know, or a person must first agree a rule, three things must hold: the money stays blocked; the alert stays in sight and cannot be closed while nothing moves the payment; and the way out is owed before live keys.
- The lost customer record and the lost contractor account are not named by the requirement and are not money, so the box does not need them. Their commands exist all the same.

**Every kind that exists** (`RECONCILIATION_KINDS`, 30 since 2026-12-30), read from the code. "Close" is `ResolveReconciliationItem` by one person. An alert that says that money may be in the wrong place is not closed by one person any more: two end it with `SettleReconciliationItemOutside`, or its own command does (`FIX-COM-005-alerts-plan.md`, section 2, lists every kind).

| Kind | What happened | The command that ends it | Proof |
| --- | --- | --- | --- |
| `PROVIDER_OUTCOME_UNKNOWN` | The answer was lost | `ReconcilePayment` or `ReconcilePayout`: `READ`, then `CONFIRM` | PF "an unknown payment"; R "a timeout, a bound read, then a staff confirmation: AUTHORIZED, the item resolved by that person"; CL "an attempt whose answer was lost: its open request is applied, and CONFIRM must name the read"; CF "a refund whose answer was lost keeps the ordinary way: its request is open, and its CONFIRM names no read"; P "READ then CONFIRM: the provider shows the payout, a person confirms it, RELEASED under that person; nothing is sent again" |
| | A payout the provider took and never reported on | The same `READ` and `CONFIRM` | P "(b) released and never reported again: a read of %s, confirmed, moves it to %s" |
| | A raise or refund whose second attempt was declined | A person looks and closes; then a new one may be asked | SR "no answer ever comes: the sweep tells a person once, and closing the item lets the next one through" |
| `PROVIDER_NOT_APPLIED` | The provider did not take a hold | None needed: the payment ends, and a card is entered again. Staff close the alert | UH "the homeowner enters a card again right away; a late report of the first hold gives a person one item, and only the second hold is charged" |
| | It was too busy for a raise, charge or refund | A staff `SEND_AGAIN` sends the same request again | CR "a retry the provider did not take is sent again only by a staff SEND_AGAIN, after the same check" |
| | It was too busy for a payout | `RepeatPayoutRelease`, a second person | P "the same request goes out under the same id; the payout is released and its item closed by the person who repeated" |
| | It rejected a charge at its only send | `RetryDeclinedCapture` | CR "may be tried again: one new request, the person closes the alert, and the charge works once" |
| | It rejected a refund at its only send | `RetryDeclinedRefund` | RF "sent once, it may be sent again: its item is closed, the new one is sent and paid" |
| | It rejected a payout at its only send | `StartPayoutAgain` | P "%s: a new request, the old item closed, everything audited, and nothing sent before the commit" |
| | It was too busy for a payout, the repeat was refused, and the payout was reported failed (#869) | `RetryFailedPayout`; if that is refused or withheld, `StartPayoutAgain` | P "G-COM-005-19: too busy, the repeat is %s, then the payout is reported failed: every attempt answered, so staff may retry, once"; P "G-COM-005-19: sent once, never answered, reported failed, retried and then %s: not started again; when every attempt answered it is, once" |
| | It refused a refund, and then also reported it as declined (#905) | `RefundPayment` again: it no longer counts | RA "%s, then the report: the amount can be asked for again, once" |
| `PROVIDER_DECLINED` | The card was declined at the charge | `RetryDeclinedCapture` | CR "asks for the same charge on the same hold under a new operation id, after the commit, and the charge works" |
| | The refund was declined | `RetryDeclinedRefund` | RF "replaces the declined one for the same amount under a new operation id, is sent after the commit, and works" |
| `PROVIDER_CALL_NOT_SENT` | A hold was never sent | None needed: the payment ends | UH "a request that was never sent: the sweep ends the payment, and the first attempt can no longer send it" |
| | A second charge or refund was stopped because the first was reported as made | The first is recorded (below); the second refund is taken back with `WithdrawUnsentRefund` | RF "it stops counting, its item is closed, nobody is asked, and it is audited"; CL "a second try that Fixora stopped before the send: the request that was sent is the one to ask about" |
| | A payout was withheld at the last check | `StartPayoutAgain` | D "G-COM-005-9 (D): a payout withheld for a dispute starts again once the contractor won, by another person than the one who closed the alerts" |
| `PROVIDER_ANSWER_CONFLICT` | A charge or refund that ended unpaid was made after all | `READ` of the hold or the refund, then `CONFIRM` | CL "a closed attempt (%s): READ moves nothing; CONFIRM records the charge once"; CF "READ moves nothing; CONFIRM records it once, closes its item and publishes it" |
| | The reports about a payout disagree, and the provider shows one clear result | `READ` of every payout named, then `CONFIRM` | P "paid at the provider: a person confirms it, RELEASED then PAID, the item closed, later reports agree"; P "failed at the provider: FAILED once confirmed; only another person may send it again, under a new id" |
| | A refund that Fixora never asked for, for example made by hand at the provider | `READ` of the list, then `RECORD_FOUND_REFUND` by a second person | RC, "FR: one person looks, another records it ..." |
| | Nobody named a payout for a request, or fewer than it was sent (G-COM-005-19) | `READ` of the account's whole payout list, then another person's `CONFIRM`. When the list shows none, it stays blocked | P "the account’s whole payout list ..." |
| `PROVIDER_CALL_MISMATCH` | The number of a hold or a charge had already carried another request (a defect). The same kind also exists for a payout and for the record of a customer or a company at the provider; this row does not cover those | `READ`, then `CONFIRM` or `CONFIRM_NOT_TAKEN` by a second person; the cases without a command are named in the last part of this file | HD "%s: gone at the provider, a second person confirms, a new card works"; "%s: no hold under it at the provider, a second person confirms, a new card works"; "the hold stands and was not charged: two people see that, and the charge is tried again once". For a charge the item can stay open to tell of the other request (HD-9) |
| `PROVIDER_ANSWER_CONFLICT` | The answer and the report about a hold disagree | `READ` of the hold, then `CONFIRM` by a second person | HD, the first of these |
| `PROVIDER_FACT_REFUSED` | The provider holds another amount than asked | Staff cancel the hold at the provider; `READ`, then `CONFIRM` ends the payment (#858) | WH "a confirmation and a new card at once: a new hold is asked for only once the wrong one ended"; WH "two people confirm at once: the payment ends once" |
| `CONFIRMATION_REQUIRED` | A report or a read settled a lost answer | `CONFIRM` | R and P, the tests of the first row; two at once: P "FIX-COM-005 Part 2: two staff confirming one read-settled release at once apply it once" |
| `APPLY_CONFLICT` | The payment changed under the answer twice | None needed: the kept answer is applied by the next run | P "the payout changes under the answer twice: one item, the request open, the answer kept and applied later" |
| `SWEEP_ADVANCE_FAILED` | The background job failed on it | It goes on when the cause is gone; staff close the alert | S "review MAJOR-2: an intent the sweep cannot advance is handed to a person and never starves the batch"; P "a good evaluation later holds the payout and leaves the item open for a person" |
| `PROVIDER_DECLINED`, `PROVIDER_NOT_APPLIED`, `PROVIDER_CALL_NOT_SENT` | A refund took nothing and nobody sends it again: the payout waits (G-COM-005-28) | Close, then a person releases the payout | P "refused while its alert is open; once a person closed it, paid in full, once, and the refund stays as it was" |
| `PAYOUT_NOT_CREATED` | The card fee could not be read | None needed: Fixora reads again | PCR "after a person got the item, the fee is read again and the payout is set up once; staff close the item" |
| | The charge shows another amount | `CheckCaptureAgain` | PCR "the amounts are equal now: the fee and the payout are recorded once, the items closed under that person, nothing sent" |
| | The card fee is as large as the contractor's share | Close: nothing is left to pay out (owner, 2026-12-02) | PCR "a later fee as large as the share is recorded, opens an item and sets no payout up" |
| `DISPUTE_OPENED`, `DISPUTE_CLOSED`, `DISPUTE_NOT_RECORDED` | One dispute with one ending. The bank decides | Close, then another person releases the payout | D "FIX-COM-005 Part 2b: only the command of a person outside the job closes a dispute item, once; the dispute and the provider are untouched"; D "the homeowner lost and every item is closed: a person releases it; the payment stays DISPUTED and no refund becomes possible" |
| `PROVIDER_FACT_REFUSED`, `DISPUTE_NOT_RECORDED` | A second dispute, or a changed outcome (G-COM-005-5, G-COM-005-8, #826) | `CheckPaymentDisputes`, then another person releases | D "a second dispute is recorded beside the first, and the payout goes only when both ended won"; D "a changed outcome ends through the check: the provider shows it won, and another person releases". Its button: #850 |
| `HOLD_NOT_RELEASED` | The job ended after work was started, and the hold is kept | `FreeKeptHold`, or `ProposeKeptHoldCharge` and `ConfirmKeptHoldCharge` by two people | `kept-holds.integration` "one person, with a reason: the whole hold is freed once and the case is closed"; "proposed by one, confirmed by another: exactly that amount, the fee on it, and the case is closed" |
| `PROVIDER_OUTCOME_UNKNOWN` | The answer to a release was lost | `READ`, then `CONFIRM` | HR "a lost answer is never sent again: a person reads the hold, confirms, and it is freed" |
| `PROVIDER_NOT_APPLIED` | The provider was not reached for a release | A staff `READ` sends the same request again | HR "the provider was not reached: a person has it sent again, under the same operation" |
| | The provider refused a release, and the hold is gone | `READ` of the hold, then `CONFIRM` | HR "the read alone moves nothing; the confirmation frees the hold in the books, once, and closes the item" |
| `PROVIDER_DECLINED` | The provider answered a release with "it was charged" | `READ`, then `CONFIRM`: the charge is recorded and can be refunded | KH "read, confirmed, recorded once without a fee or a payout, and refunded the ordinary way" |
| `PROVIDER_NOT_APPLIED` | A release certainly did nothing, and the work was completed | A `READ` takes it back, then `CapturePayment` | KH "the provider %s: a person takes the release back, and the work is charged at the agreed price" |
| `PROVIDER_ANSWER_CONFLICT` | A false report that the hold of an ended payment was charged | `READ` by one person, `CONFIRM` by another | KH "one person reads it, another confirms: a new card is held and charged" |
| `HOLD_NOT_RELEASED` | The kept hold of an ended job was reported as charged or disputed | `READ` by one person, `CONFIRM` by another: a real charge is recorded, a false report is set aside and staff decide as above | KH "...: one asks, another confirms, and it is recorded without a fee or a payout, then refunded"; KH "the report is false and the hold still there: two people say so, and staff then decide as usual" |
| `WORK_ORDER_NOT_CHARGEABLE` | A charge was held back because the job ended, and no work was started | None needed: the hold is freed by the regular check (#912) | HR "a charge held back because the job ended: the check finds that payment too" |
| `PROVIDER_ANSWER_CONFLICT` | A refund that was recorded as paid failed afterwards (G-COM-005-37, G-COM-005-42) | `READ`, then `CONFIRM` by a second person; for one made by hand at the provider `TAKE_BACK_FOUND_REFUND` | FF "one asks, another confirms: it is owed again, a new refund is possible once, and never more than was charged"; RC "another person takes it back: what it covered is owed again once, and can be refunded once the list agrees" |
| `CHARGED_JOB_ENDED` | The card was charged, and the job was taken back or cancelled before its work was completed, or its completion has not reached Commerce after three days (G-COM-002-27) | `RefundPayment`, in two parts for the whole charge, then close. A completion that arrives late lets it be closed too. What a company is paid for work that was started and not completed is an owner's rule: until then it stays open | `charged-job-ended.integration` "the whole charge is refunded, in two parts: only then can the item be closed, and it does not come back"; "the completion arrives late: the company did the work, so the item can be closed and stays closed" |
| `UNMATCHED_AUTHORIZATION`, `_CAPTURE`, `_REFUND`, `_DISPUTE`, `_PAYOUT` | A report that matches no payment. While a dispute among them is open, no payout is sent (G-COM-005-7) | `ResolveUnmatchedReconciliationItem`; for a charge, a refund or a payout two people, with `SettleReconciliationItemOutside` | UI "lists the item with neither a payment nor a payout, closes it once with an audit row, and moves nothing else" |
| `PAYEE_NOT_READY` | The provider does not say that a company's account is active, so a payment or a payout was stopped (G-COM-002-7) | None moves money: only the provider's own later answer opens the way. Staff close the item with `ResolveUnmatchedReconciliationItem`; the next stop opens a new one | `payee-status.integration` "the list names the company; staff close it, its own members may not; the next stop opens another" |
| `UNREADABLE_PROVIDER_EVENT` | A genuine report of the provider that Fixora cannot read (G-COM-006-3) | A person looks it up at the provider and closes with `ResolveUnmatchedReconciliationItem`; nothing is concluded from it | `unreadable-events.integration` "staff close it with a reason; an old event stays known and a new one opens a new item" |
| `PAY_WAITS_CHARGE_DIFFERS`, `PAY_WAITS_UNFINISHED_JOB`, `PAY_WAITS_DISPUTE_LOST`, `PAY_WAITS_DISPUTE_UNSETTLED`, `PAY_WAITS_REFUND_PAID` | A company's pay waits because an owner's rule is missing (G-COM-005-16, G-COM-004-1, G-COM-005-6, OD-W6-06) | None yet: the rule comes first. The item cannot be closed while its cause holds (`PAY_UNDECIDED`) | EC, KH and DF "FIX-COM-005 box 4" (last part of this file) |
| `PAY_WAITS_REFUND_UNCLEAR` | A refund that may have been paid holds the pay, and its own items are closed | `ReconcilePayment` (`READ`) on that refund, and what follows from it. Without a clear answer the item stays (`PAY_UNDECIDED`) | P "a refund that may have been paid holds the pay ..." |
| `WORK_ORDER_NOT_CHARGEABLE` | The job ended before the hold was sent | Close: nothing was held | `commands.integration` "FIX-COM-004 review MAJOR-1: a cancelled work order is never charged (G-COM-004-1 a)" |

A refund request is no alert: a person asks for it, and it is audited (PF "a refund request").

**A clear record and no command on `main`: these hold the box open**

| # | Exception | Kind | Brought by |
| --- | --- | --- | --- |
| 1 | A payout whose attempts all answered and that was reported failed, but Stripe's "made" report came before its answer "pending": to a repeat, or to a request sent once whose retry was then refused or withheld (G-COM-005-32). Nothing can pay the contractor. When the answer to the repeat is a "no", staff can start the payout again since 2026-12-27 (G-COM-005-19) | `PROVIDER_NOT_APPLIED` | **Built 2026-12-28:** P "sent once, and the report beat its answer "pending": ... started again, paid once", "sent again, and the report beat its answer ...: staff may retry, once", and four cases that stay refused |
| 2 | A refund that was sent again and paid while a dispute was recorded (G-COM-002-32). The provider says that it paid, and the only alert says that it did not take the request. That alert can be closed, and then nothing tells anybody | `PROVIDER_NOT_APPLIED` | **Built 2026-12-28:** D "sent again and paid while a dispute is being recorded: an item of its own says the money went out" |
| 3 | A charge Fixora withheld because the job was taken back or cancelled: nothing was sent, the card is still held, and the payment waits for good. Its alert can be closed | `WORK_ORDER_NOT_CHARGEABLE` | Built: #910 and #912 give the hold back when no work was started; otherwise staff decide (#1075, last part of this file) |
| 4 | A charge that was declined once, or never sent, whose hold is more than 7 days old (G-COM-005-14): nobody can try again (`HOLD_LAPSED`), and its alert can be closed | `PROVIDER_DECLINED`, `PROVIDER_CALL_NOT_SENT` | **Built 2026-12-28:** `ended-charge.integration`. The payment ends and the homeowner enters a card again |

**Nobody can know, or a person must first agree a rule.** Under the line above the way out is owed before live keys, not for this box. The money is blocked in every row.

| Exception | Register | Stays in sight? |
| --- | --- | --- |
| A lost answer, and the provider shows nothing: hold, raise, charge, refund | G-COM-002-16 | **Built 2026-12-29:** two people end it (last part of this file) |
| A charge whose hold the provider shows as cancelled | G-COM-005-14 | Ended by `CONFIRM` of that read since 2026-12-28 (`ended-charge.integration`); until then it stays in sight |
| A hold whose answer and report disagree, or whose id already carried another request | G-COM-005-29 | **Built 2026-12-29** where the provider's record shows what became of it: two people end it (last part of this file, with the cases that stay closed). Until then it stays in sight: PS "review B-1: a held fact contradicting the call answer Commerce never applied is a conflict; nothing moves (PC-9)"; R "Part 15: the id was claimed with another request (MISMATCH): one item, the request closed, nothing sent under it" |
| A charge whose id already carried another request | G-COM-005-29 | **Built 2026-12-29:** two people record a charge or an end that somebody doubts; a hold that is simply gone needs one person (HD-2). The cases that stay closed are in the last part of this file. Until then: CR "nothing proves what it did: no second try, and its last alert cannot be closed" |
| A charge that was sent more than once and then declined | G-COM-005-12 d | **Built 2026-12-29:** two people end it when the hold still stands uncharged, and the charge can be tried again (last part of this file). Until then: CR "is not proven declined: no second try, and its last alert cannot be closed" |
| A charge of another amount than asked | G-COM-005-16 | Built 2026-12-28 for a job that ended, and 2026-12-29 for every other one (last part of this file): two people record what was charged. What the company is paid for it waits for a named owner; since 2026-12-30 one item says so and stays (`PAY_WAITS_CHARGE_DIFFERS`). Until it is recorded, yes: CR "a charge: its last alert stays open, by the answer and by a report" |
| A charge tried twice with different fees, and made after all | G-COM-005-21 | Built 2026-12-29: recorded with the fee that the provider names, CL "the provider names the fee it took ..." (two). When it names none that fits: two people record it without a fee (2026-12-30), CL "G-COM-005-21: the provider ...: never by one person; two people record the charge without a fee ..." (three) |
| A charge or refund whose own answer and the provider's record name different amounts | G-COM-005-20 | Built 2026-12-28 for a charge that the record shows exactly as asked: two people. A refund: two people since 2026-12-29 (RS-2). Yes (`CONFIRMATION_WAITING`): CL "the item that says the hold was charged cannot be closed instead of confirmed" |
| A wrong hold that was reported as charged | G-COM-005-15, G-COM-005-24 | When the provider shows it gone, two people end it since 2026-12-28. When it really was charged, still open. Yes, also after the payment ended |
| A refund of another amount, or sent more than once and then refused | G-COM-005-17 | Two people settle it since 2026-12-29 (RS-2, RS-9). **Another amount:** not closable once the provider's record shows it (`CONFIRMATION_WAITING`, RS-11). **Sent more than once and then refused:** closable on purpose, since 2026-12-30 by two people (`FIX-COM-005-alerts-plan.md`): an open alert stops every further refund of the payment (G-COM-002-14), and the refund keeps counting, so never too much goes back |
| A refund shown as paid under a reference that another refund holds | G-COM-005-13, point 6 | Yes (`CONFIRMATION_WAITING`): CF "one refund at the provider is recorded for one refund here only" |
| A refund that was paid while the bank's dispute was being reported (#900 stops the send only when the report comes first) | G-COM-002-26 | **Built 2026-12-30 (last part of this file):** two people record it from the provider's own record, and the payment stays `DISPUTED`. Until then it stays `REQUESTED`, and its alert is closable on purpose, as every refund's alert |
| A refund that was tried twice, could not be reached, or was tried before an earlier one was reported paid | G-COM-002-29 | **Closable on purpose,** for the same reason. The amount keeps counting, so never too much goes back, until two people end it with the provider's record. RA "tried twice, and every item closed: closing alone does not free the amount" |
| A tried refund of a partly refunded payment that is then disputed | G-COM-002-29 | Yes (`INTENT_OPEN`). Only the open item of the dispute holds the send back: D "a real dispute of a partly refunded payment: no single person ends the waiting refund, and it is not sent". Two people end it (G-COM-002-29) |
| A payout in one of the other orders of G-COM-005-19: reported paid and then failed, "made" dated after "failed", a report without our number, an attempt without its answer | G-COM-005-19, G-COM-005-26 | **Built 2026-12-29:** two people settle it on the provider's own record (last part of this file). Where nothing can be read it stays blocked, with an open item (`PAYOUT_STUCK`) |
| A dispute the homeowner won: who bears the loss | G-COM-005-6, the owner with counsel | The payout stays refused. The payment reads `DISPUTED`. Since 2026-12-30 one item says so and stays (`PAY_WAITS_DISPUTE_LOST`) |
| A payout after a refund the provider could not be reached for, that is unclear, or that was sent more than once | G-COM-005-28, G-COM-002-29 | The payout stays refused (`REFUND_RECORDED`), and its reasons say so |
| A payout after a refund that was really paid: what the contractor's share then is | OD-W6-06, the owner | The payout stays refused (`REFUND_RECORDED`). Since 2026-12-30 one item says so and stays (`PAY_WAITS_REFUND_PAID`) |
| A dispute the check finds at the provider and no report ever told of (#826) | G-COM-005-5 | The payout stays refused, and the finding is on the payment |
| A payout the provider was too busy for, whose releaser also judged the dispute (#826) | G-COM-005-23 | **Built 2026-12-29:** a third person who judged nothing sends the same request again within 23 hours. After that it stays blocked (`PAYOUT_STUCK`) |
| Finished work that was closed as taken back at the same moment | G-COM-002-27, the opposite order | Yes, and **built 2026-12-28**, last part of this file (W-10): `RetryDeclinedCapture` charges it once the work reads completed |
| A payout of another amount, two paid payouts of one request, a payout nobody can find, or a request key that is lost | G-COM-005-9 | While the payout is still being released: yes (`INTENT_OPEN` or `PAYOUT_STUCK`), P "G-COM-005-9: a stuck payout never disappears". Once a payout is recorded as released or paid: two people end the alert, and news opens it again (PN-6, last part of this file), P "after ${state}: the alert stays until two people end it, and news opens it again" |
| A first hold that the provider refused while another hold is named for the request | G-COM-005-51 | Yes (`REQUEST_STUCK`) until two people end it with the look at every hold, FA "a first hold (%s): the payment waits, so nobody closes the last item ...". It stays when that list shows a hold that nobody can place (EH-3), could not be read to its end, or does not show every named hold (EH-2): tell the commerce lead |
| Whose a payout is, when the provider's data changes after two people settled it, or when the own answers of several payouts name one payout at the provider | G-COM-005-58 | Yes (`PAYOUT_STUCK`), and nothing is sent for them: P "three requests: each is held and shown; once two people settled whose it is, that one may go out again, and only that one". No command ends the alert of the others |

**Money can already be out (2026-12-30).** In these three cases the table above does not hold: the money is not blocked, because it can have left before Fixora learns of it. Each is accepted for test money only, each blocks live keys, and none of them is solved. Since #1357 staff also see when the provider's reports stay away as a whole (G-PROD-006-5); that shows no single missing report, so it closes none of these cases. An owner accepted for test money that this box is not met (2026-12-30); each stays on the "before live keys" list.

| Case, by area | Register | What can already be out |
| --- | --- | --- |
| Payouts: the provider reports a payout as failed, staff send it again, and then the first one is reported paid | G-COM-002-20 | Both payouts. A person is told only afterwards, and nothing takes one back |
| Refunds: the provider pays out a refund that it had declined, after a new one went out | G-COM-005-13, point 1 (Z-63) | Both refunds. The check before the new one cannot rule it out |
| Payouts: a refund is reported paid, or a dispute arrives, after the company's payout or a refund went out | G-COM-005-6 for a dispute; for a refund OD-W6-06 | The payout or the refund. Nothing takes it back, and who bears the loss is not decided |

Two more cases are solved. A dispute that matches no payment stops every payout that is not sent yet, and staff have its item 10 to 15 minutes after the report (G-COM-005-7, #1348): D, the group "G-COM-005-7, option C". A payout that went out before the report is the last row above. And since #1291 (2026-12-30) a charge for a job that was taken back or cancelled before its work was completed (G-COM-002-27): staff get an item, `CHARGED_JOB_ENDED` in the first table, and it cannot be closed before the homeowner has the whole charge back or the completion is on record: `charged-job-ended.integration` "the whole charge is refunded, in two parts: only then can the item be closed, and it does not come back". No payout becomes payable by it. What a company is paid for work that was started and not completed stays an owner's rule.

**Found by this reading, and repaired here.** The code let staff close the last alert of a hold whose answer and report disagree, of a hold or charge whose id was already used, and of a charge that only a report or a status read called declined. The payment then waited for good, a new card was refused, and no list showed it. `isLastSignOfStuckRequest` now holds these alerts back (`REQUEST_STUCK`). No state, event, permission or migration changes, and nothing new is sent. Recommended option taken under the part-owner's standing instruction.

| Rule, broken by hand once | Test that failed |
| --- | --- |
| A hold with a conflict is not held back | PS "review B-1", the first of the two |
| A charge that nothing proves free is not held back | CR, 17 tests, among them "after a decline that only a status read showed: the hold was cancelled" |
| A charge that was never sent is held back as well | CR "the call was never sent, and the request is replayed later" |
| A mismatch is held back although the only send was declined | CR "the only send was declined: its alert can be closed, as the retry asks for" |
| Box 2: a reported refund may be sent again | RF "the second one withdrawn, or being withdrawn" |
| Box 2: a refund shown as paid is not in the way of a new one | CF "a confirmation and a new refund of everything that was free before" |
| Box 2: a second payment for a job with a live one is allowed | WH "a confirmation and a new card at once" |

## Primary flow and other lines

| Line | State |
| --- | --- |
| Step 1, the matrix | Built (box 1) |
| Step 2, the failure battery | Built: sections 4.1 and 4.2; duplicate events in CN; the policy version between authorization and capture in PF "D-10"; the raise race in PF "D-9" |
| Step 3, the fallback | Open for the rows above |
| Policy name and version; a missing or placeholder version refuses | Built: PF "D-10"; C and P for no active version |
| Each manual money action records actor, reason, before and after | Built: PF "D-11"; C "G-COM-005-1"; P "Part 10"; CR "is audited with its reason"; UI. A refused second person leaves an audit row of its own (G-COM-005-10) |
| Each job's terminal failure and escalation | Built for the payment sweeps: S and PS "handed to a person", D "a sweep that keeps failing". A payout evaluation that keeps failing five counted times opens an alert (#818, FIX-COM-004) |
| Each key rule broken by hand | Recorded: section 7, P2b-3 and each later section |
| Independent review | Every part on `main` was reviewed and approved, #770 included. The parts not merged are each reviewed before they merge |

## Proven with a stand-in, real path proven where

The Commerce suites replace the other domains by a stand-in, so that each refusal can be scripted. A rule proven only that way says nothing about the real answer. This table names the test that joins the real domains. **RT** is `apps/api/src/commerce-routes.integration.test.ts`: the API's own composition, with the real Service Execution, Fulfillment, Trust & Risk and policies; only the payment provider is scripted.

| What the stand-in answers | Where | Real path |
| --- | --- | --- |
| The policy of a hold, a charge, a refund and a payout | C, CR, P, PF | RT, over HTTP, with the policies active |
| The agreed price at a hold and a charge | C | RT: the agreed price is sent. The refusals (no scope, no price) run with the stand-in only |
| The new price at a raise, and that the change was approved | C, PF "D-9" | RT "an approved scope change raises the hold to the new price ...": refused while the homeowner has not approved, sent with the new price after |
| The rules at a second try of a declined charge | CR | RT, the same test: declined, tried again, taken, the alert closed |
| A company blocked by Trust & Risk | P | RT "a real Trust & Risk block on the company stops its payout, at the evaluation and at the release" |
| An open claim | P | `apps/worker/src/commerce-worker.integration.test.ts`: the real read, open and none |
| The scheduled evaluation of payouts | P, S | WE "G-COM-004-11: the worker's payout job asks the REAL Trust & Risk for the release rule: none, a rule that says no, a rule that says yes" (#860). The real job was refused until then |
| That a payment may be created after the work is completed (OD-COM-004-01) | C | `apps/api/src/payment-after-completion.integration.test.ts` "the work is completed first: the payment is then created, held and charged, for the company that did the work", with the real Fulfillment (#864). It was refused until then |
| Whose job it is, just before a hold and a charge (G-COM-002-22) | C | The same file: "both pressed at once, again and again: a charge is sent once or not at all, and whoever pressed is told which" (#883) |

## What blocks what

**Blocks DONE**

1. ~~The preconditions.~~ Met: FIX-COM-002 (#768) and FIX-COM-004 (#782) are DONE.
2. ~~Boxes 2 and 4.~~ Recorded as not met; an owner accepted that for test money only (2026-12-30).
3. ~~First on `main`.~~ Met: #1318 (an alert about money is ended by two people), #1338 (payouts compared with the provider's list), #1337 (G-COM-005-51), #1349 (whose a payout is, G-COM-005-56 and -57), #1348 (no payout while a reported dispute matches no payment, G-COM-005-7) and #1344 (another hold reported for a decided request, G-COM-005-59 and -60).
4. Then, in one commit of #1061: the status, `node scripts/reconcile.mjs --sync`, and the independent HIGH review of the final head. FIX-CON-010, FIX-TECH-013 and FIX-OPSW-008 follow after it.

**Blocks live keys, not DONE:** the "before live keys" list is section 13 of `docs/execution/wave-11/paid-pilot-readiness-checklist.md`, one row for each gap; the runs at the provider that ADR-0019 and ADR-0021 ask for; the table of what nobody can know; and a new decision for every rule adopted for test money only.

**Not needed for this requirement:** the payment screen and its buttons (FIX-OPSW-008), Staging, a Stripe account.

**One question for an owner is open, and it blocks live keys** (corrected 2026-12-29, twice; an earlier text said that none blocks this requirement). What the company is paid after a charge of another amount (G-COM-005-16) is a decision of a named owner. Until then the charge is recorded without a fee and without a payout, and that pay waits. Box 4 is not ticked for it, among others.

**For the lead to confirm:** OD-W6-08 names "a named engineer" with "the audited staff script". The script reaches every payment command under `/manage/` except `startPayeeOnboarding` (`scripts/staff/staff-call.test.mjs`); its runbook lists them since 2026-12-30 (`docs/runbooks/staff-script.md`, "Payments and payouts"). The staff commands of the customer record and the account carry no idempotency key, so the script refuses those too. Who holds the role is kept outside this public repository.

## Can it be DONE without Staging or a Stripe account?

**Yes.** The requirement's own words: "Live provider runs (FIX-VS-007 Part 2)" are out of scope, the data changes are "Test data only", and the objective is to "prove, as one battery". No box names Staging or a provider account. The payment screen (FIX-OPSW-008) is out of scope too. What the scripted provider cannot show is how Stripe itself behaves.

**Settled for test money (2026-12-30):** the requirement is closed with boxes 2 and 4 recorded as not met. Neither the run at the provider (Z-63) nor Z-88 had to be answered for that.

> **G-COM-005-1, -2 and -3, and the finished parts of 2026-12-24.** Moved unchanged to the archive on 2026-12-30, each under its own name:

- [G-COM-005-1 (2026-12-24): every capture carries a reason](FIX-COM-005-plan-archive.md#g-com-005-1-2026-12-24-every-capture-carries-a-reason)
- [G-COM-005-3 (2026-12-24): lock the disputed payment first](FIX-COM-005-plan-archive.md#g-com-005-3-2026-12-24-lock-the-disputed-payment-first)
- [G-COM-005-2 (2026-12-24): a dispute reported before its capture is recorded](FIX-COM-005-plan-archive.md#g-com-005-2-2026-12-24-a-dispute-reported-before-its-capture-is-recorded)
- [The payout after a dispute has ended (2026-12-24, its own pull request)](FIX-COM-005-plan-archive.md#the-payout-after-a-dispute-has-ended-2026-12-24-its-own-pull-request)
- [Two people for a disputed payout (G-COM-005-4, 2026-12-24, its own pull request)](FIX-COM-005-plan-archive.md#two-people-for-a-disputed-payout-g-com-005-4-2026-12-24-its-own-pull-request)
- [A declined charge may be tried again (2026-12-24, its own pull request)](FIX-COM-005-plan-archive.md#a-declined-charge-may-be-tried-again-2026-12-24-its-own-pull-request)
- [Disputes that the reports cannot settle (G-COM-005-5, G-COM-005-8, 2026-12-24, its own pull request)](FIX-COM-005-plan-archive.md#disputes-that-the-reports-cannot-settle-g-com-005-5-g-com-005-8-2026-12-24-its-own-pull-request)
- [A declined refund may be sent again (OD-COM-003-03, 2026-12-24, its own pull request)](FIX-COM-005-plan-archive.md#a-declined-refund-may-be-sent-again-od-com-003-03-2026-12-24-its-own-pull-request)
- [A refund that was paid although its request was closed (G-COM-005-13, 2026-12-24, its own pull request)](FIX-COM-005-plan-archive.md#a-refund-that-was-paid-although-its-request-was-closed-g-com-005-13-2026-12-24-its-own-pull-request)
- [A charge that worked although its attempt reads declined or unknown (G-COM-005-12, 2026-12-24, its own pull request, on the refund part above)](FIX-COM-005-plan-archive.md#a-charge-that-worked-although-its-attempt-reads-declined-or-unknown-g-com-005-12-2026-12-24-its-own-pull-request-on-the-refund-part-above)
- [A refund that was never sent may be withdrawn (G-COM-005-13, 2026-12-24, its own pull request)](FIX-COM-005-plan-archive.md#a-refund-that-was-never-sent-may-be-withdrawn-g-com-005-13-2026-12-24-its-own-pull-request)
- [A refund the provider refused to take may be sent again (G-COM-005-17, 2026-12-24)](FIX-COM-005-plan-archive.md#a-refund-the-provider-refused-to-take-may-be-sent-again-g-com-005-17-2026-12-24)

# Box 4: a rejected charge, and a stuck request that stays in sight (2026-12-25, its own pull request)

Tier HIGH. Test money only. No migration, state, event or permission. Rule: `docs/04-domains/07-commerce.md`, amendment of 2026-12-25 (recommended option taken under the part-owner's standing instruction of 2026-12-24, not a separate answer).

**Example.** Fixora charges Ali's customer $200, and the provider rejects the request because of a setup mistake. No money moved. Before, staff could close the alert, nobody could charge again, and no list showed the payment. Now the alert stays until staff press "Try again" and the charge goes on.

| # | Decision | Rejected |
| --- | --- | --- |
| S-1 | A rejection counts like a decline when it is the call's own answer, its code is `PROVIDER_REJECTED`, and the request was sent exactly once. Read under the same locks, and again just before the send | Accepting "unavailable": the same request can be sent again as it is |
| S-2 | The item of such an attempt is closed by the retry and raises no doubt, so the same person may try again. An item of another kind about it stays a doubt (`RECONCILIATION_ITEM_OPEN`, then `SECOND_PERSON_NEEDED`) | Counting every item of the attempt as settled |
| S-3 | A charge reported for a rejected attempt opens its own item (R-12 widened) | Keeping it silently under the rejection |
| S-4 | `PAYMENT_CAPTURE_FAILED` is published for the first **declined** attempt, also when a rejected one came before it | "The first attempt": a decline after a rejection would never be announced |
| S-5 | The last open item about a hold or charge whose payment still waits cannot be closed (`REQUEST_STUCK`): made for another amount; a rejected charge; a charge sent more than once and then declined or rejected | Every item of the request: a second alert, or a doubt, could then never be settled |
| S-6 | A declined charge sent once and every refund are left alone. (Amended 2026-12-28, Q-5 below: the last item of a declined or never sent charge now stays too.) While an item about a refund is open, no further refund of the payment is possible (G-COM-002-14), so an item that stays would end them for good. The entry for a refund rejected for another reason (G-COM-005-17) needs a way out, not only an alert that stays: an open alert would stop another declined refund of the payment from being sent again | Holding every item of a waiting payment |
| S-7 | Once a charge of any attempt was reported and the payment still waits, the last open item about all its attempts stays (`REQUEST_STUCK`). Decided under the payment's lock | Per request only: a stopped second try has an item of its own, and closing both would hide the payment |

**Tests, and each rule broken by hand once** (`capture-retry.integration` unless named otherwise):

| # | Broken | Test that failed |
| --- | --- | --- |
| S-1 | Any "not applied" counts; the number of sends ignored; a rejection never counts | `untaken-hold`: "the rule is about a hold only ..."; "not when the provider was too busy at the first send and rejected the second"; "may be tried again: one new request ..." |
| S-2 | The rejected item raises a doubt; every item of the attempt counts as settled | "its alert cannot be closed ... the same person may try again and again"; "a doubt about it is closed first ..." |
| S-3 | The report kept silently; an item for every charge "not applied" | "a charge reported for it opens its own alert ..."; `untaken-hold`: "the rule is about a hold only ..." |
| S-4 | No event after a rejected attempt; an event for every decline | "rejected first and declined next: PAYMENT_CAPTURE_FAILED is published once" (both) |
| S-5 | The amount ignored: in all, in the answer, in the report | "a charge: its last alert stays open ..."; "also under an older alert ..."; `proofs`: "a reconciliation mismatch ..." |
| S-5 | Every open item held; the rejected item not held; a doubt held; "sent twice" ignored | "only the last alert stays ..."; "its alert cannot be closed ..."; "a doubt about it is closed first ..."; "is not proven declined ..." |
| S-6 | A charge sent once held as well; the payment's state not read | "a declined item a staff member closed already does not stop the second try"; "once the payment has moved on, its alert can be closed" |

**Review round 1 (2026-12-25).** Refunds of another amount were held back at first; with G-COM-002-14 in force, that ended every further refund of the payment, so S-6 now leaves them out. S-7 is new. Broken by hand, each with a failing test in `capture-retry.integration`: refunds held back again ("a refund is not held back ..."); a reported charge not held, held without any report, or judged per request only; and decided without the payment's lock ("... tried again and then reported: the last of all its alerts stays", both). **Not caught on its own:** the payment's state read a second time under the lock. The same check runs just before it; the second one only matters when the payment moves in between.

The first breaking found two gaps (the answer's amount under an older alert, the payment's state); "also under an older alert ..." and "once the payment has moved on ..." were added for them.

**Part 1 of 2.** A hold of another amount is only kept in sight by this change, not solved: box 4 stays open. This is register entry G-COM-005-15, which comes with the completion evidence (#781), like -16 and -17. Part 2 is the section after this one.

**Changed 2026-12-25.** S-5 now also holds the alert of every charge that was sent and that nothing proves took no money, and of a hold in conflict: "Found by this reading", part "Completion evidence".

**Limits.** A rejected charge can no longer be tried once its hold is 7 days old; its item then stays open (G-COM-005-14 covers a hold that is gone). Items closed before this change are not opened again. A raise of another amount is not covered. No command ends a charge or refund of another amount (G-COM-005-16). The staff list showed the 50 oldest open items only, so items that cannot be closed could push newer ones out of sight; since 2027-01-01 staff can read on to every open item. Also for G-COM-005-16: staff may close the alert of a charge declined once; when a report that it was charged arrives later and matches no attempt, the payment has no alert of its own, although every further try is refused. The report reaches a person in the list of unmatched reports, which does not name the payment (found by the review of part 1). Since 2026-12-31 the staff page of the payment says that such a report waits there, with a link (`unmatched_report_open`; KH "a report that Fixora could not match waits on the list of unmatched reports"). The button for `retryDeclinedCapture` on the Operations page is a pull request of its own (FIX-OPSW-008).

# Box 4, part 2: a hold of another amount than asked (G-COM-005-15, 2026-12-25, its own pull request)

**The case.** Fixora asks for $300 and the provider holds $280. Part 1 only keeps that payment in sight. This part gives it an end: staff cancel the hold at the provider, `READ`, and `CONFIRM`; the payment ends and the homeowner enters a card again.

| ID | Decision | Rejected |
| --- | --- | --- |
| H-1 | `ReconcilePayment` serves it, on the reads of G-COM-005-13 | A new command, or closing the item: both would rest on a person's word |
| H-2 | Only "cancelled" counts. Still held, charged and failed reads are all nothing | Keeping "charged" as a finding: nobody may record a charge that was never asked for |
| H-3 | The wrong hold must be exactly one, with a reference, by every kept answer (a pending one too) and every report together | Taking the newest report: a second hold would be left behind unseen |
| H-4 | An open request counts only while its answer is lost. The confirmation closes it with a person | Closing it as applied: nothing was applied |
| H-5 | The payment ends by the existing step for a hold that was never taken (`AUTH_FAILED`), with a reason of its own | A new state |
| H-6 | A request whose hold a person confirmed as gone no longer stands in the way of a new card. That is read from the latest read (a newer one that shows the hold again counts) and the items | The item's time alone: request and item change in one transaction and get the same time |
| H-7 | Fixora does not cancel the hold | An automatic cancel: it would be a new kind of call to the provider, not decided |
| H-8 | A charge reported for this hold, before or after the read, refuses the confirmation (`CHARGE_REPORTED`) and every new card for the job. The payment gets an item at once, and the last one cannot be closed | A newer read, or a closed item, clears it: the read never shows a charge of another amount, so the card could be charged twice |
| H-9 | A colleague's read that is newer than the confirmed one and shows nothing opens an item when the payment has ended | Not counting that read: a failed read would then pass as proof that the hold is gone |

**Tests:** `wrong-hold.integration` (38) in Commerce, and in the payments package `calls.integration` ("a hold is read only for being gone").

**Broken by hand, each caught and restored** (`wrong-hold.integration` unless named otherwise):

| # | Broken | Test that failed |
| --- | --- | --- |
| H-1 | The finding not looked at; a report since the read ignored; whoever closed a conflict may confirm | "a person's word alone never ends it ..."; "a report of the hold since the read ..."; "whoever closed an alert ..." |
| H-2 | "Charged" kept as a finding; the read gives a fact; the wrong question asked at the provider | `calls.integration`: "G-COM-005-15: a hold is read only for being gone ..." (all three) |
| H-3 | The call's answer or the reports ignored; two holds accepted; the asked amount accepted | "two different holds, or one of the asked amount ..."; "a hold that only a report told of ..." |
| H-4 | An open request counts always; it is left open | "a hold that only a report told of, its own answer lost ..." |
| H-5 | A payment that no longer waits is read; the items stay open | "READ sees the hold gone and moves nothing ..." |
| H-6 | The new card refused | "a hold that only a report told of, its own answer lost ..." |

**After the first review of part 2 (2026-12-25).** One mistake: a report told of hold A while the request was out, and the request itself then answered "pending" about hold B. Only A was looked at, so the payment could end and a new card be held while B might still be made. Every kept answer now counts (H-3), and the test failed before the change ("the call's own answer is still pending ..."). The staff way of the runbook, a hold cancelled on the provider's dashboard, now has its own tests: reported before and after the read, with the request's own answer kept and lost. H-6 now looks at the latest read instead of the last one that found something. Not covered, before live keys: a second hold reported without the request or the first hold (G-COM-005-15). An answer that cannot be read ("pending" without a reference) counts as lost, as for every other call.

**Joined with part 1.** The last item about a wrong hold cannot be closed by hand (`REQUEST_STUCK`); confirming the read closes it. For a charge that the provider's record shows as made, `CONFIRMATION_WAITING` is answered before `REQUEST_STUCK`, because it names the way out (`closed-charge.integration`).

**Joined with the newer refund and charge steps, and with the rules of G-COM-002-22 and G-COM-002-23 (2026-12-25, later).** No rule of part 2 changed. Whether the provider's record showed a charge is asked in one place, `isChargeReported`; the second copy that the join brought is gone. Two tests are new. Another attempt of the same call answered the asked amount, or something nobody kept the amount of: nothing is read or ended. A job taken back while its payment waits on a wrong hold: the payment still ends, and no new card is held for that company. A cancellation at the provider still reaches this rule as a report about the hold, because only a release that Fixora itself asked for is reported as a release (G-COM-004-1). Broken by hand again after the join, seven rules, each caught: the finding, a report since the read, the amount and the hold another attempt named, the new card after a gone hold, whoever closed a conflict, and the charge the record shows. Later the same day the corrected charge step was joined (G-COM-005-21, `FEES_DIFFER`): a read and what it means are saved together, and the payer and members of the company may no longer ask either, also about a wrong hold (tested here).

**After the independent review (2026-12-25).** Three findings, each reproduced by a test that failed first:

- **A new card refused and nobody told (H-9).** Ana's read showed the hold gone. Bob asked again, Ana confirmed, and Bob's read then failed. The new card was refused, and every item was closed. The payment now gets an open item in the transaction that keeps Bob's read. A read asked before the confirmed one is older news and opens none.
- **A reported charge was not looked at (H-8).** The provider reported the wrong hold as charged. The report names only the hold, so it joined no request: the payment could end and a new card be held. A charge reported without an amount counts too; a declined one does not. The sweep names the payment when the charge was reported before Fixora knew the hold, and opens no second item.
- **A test was missing.** A report that names only the hold, when the request's own answer was lost.

Broken by hand, eleven, each caught by `wrong-hold.integration`: no item for the unclear read; an older read opens one; the confirmation not refused; the new card not refused; the item closable; nobody told at receipt; the sweep not looking at the hold; the sweep opening a second item; a declined charge counting; the holds that answers and reports named not looked at; the hold's reference not looked at. Two of them were first not caught, and their tests were made sharper.

**After the second review (2026-12-25).** Approved. One order is not covered and was not built here: the hold confirmed gone, a new card held, and only then the old hold reported as charged. The new payment can still be charged. It is registered as G-COM-005-24 and blocks live keys.

**A dispute counts as a charge (H-10, G-COM-005-27, 2026-12-25, its own pull request; tier HIGH).** H-8 read charge reports only. A dispute that names the wrong hold proves the same, so `isHoldReportedCharged` asks for it too (`isDisputedCharge`, on the reference kept since migration 0149). Every place that asked before refuses now: the confirmation, a new card when it is asked for and just before it is sent, and the closing of the last alert. Whether a declined charge may be tried again does not ask it: not part of this change. **Rejected:** widening `hasReportedCharge`, which that other rule shares; and an item on the payment for each such dispute, because the unmatched-dispute item exists.

Tests, in `wrong-hold.integration`, six of which failed before the change: "G-COM-005-27: a dispute names the hold ..." (four), "... the dispute comes after the payment ended ...", "... after the new card was entered and before it is sent ...", and "... a dispute of another charge, or one the provider declined, stops nothing" and "... a reference of one provider says nothing about the same one of another".

Broken by hand, four, each caught and restored: the dispute not asked for; any dispute counts; a declined dispute counts; the provider not compared (caught only after the last of these tests was added).

# Four gaps of box 2 and box 4 (G-COM-005-25, -14 with -24, -32 and G-COM-002-32; 2026-12-28)

Tier HIGH, test money only. Each is the recommended option of the register, taken under the part-owner's standing instruction; he may overrule it. No migration, route, permission or event is new.

| # | Decision | Rejected |
| --- | --- | --- |
| Q-1 | A raise, a charge or a refund the provider did not take goes out again for 23 hours after its first claim only: the limit and the function of a payout. Asked in the claim, before every other check, by the database's clock | A check at the button only: a delayed step would send late |
| Q-2 | After that the request is closed with a person, its item stays, and an audit record says why (`REPEAT_WINDOW_OVER`). The `READ` that found it too late goes on to ask the provider's record | Leaving the request open: its item could then never be closed |
| Q-3 | A refund that ends this way still counts against what may be refunded. Nobody withdraws it, because the lead adopted for test money that a refund that was sent is never withdrawn (C-20; no owner was asked). Since 2026-12-29 two people can confirm with the provider's record that it took nothing (G-COM-002-29), and then it no longer counts | A withdrawal built without that answer |
| Q-4 | A payment that waits for its charge ends (`AUTH_FAILED`) by a person only: by `CONFIRM` of a read that shows the hold as cancelled, or, when no charge was ever sent, by closing the last item once the hold is older than seven days. Never when an answer, a report, the provider's record or a dispute says that the hold was charged | Ending it by a job, or on age alone when a charge was sent |
| Q-5 | The last item about any charge of such a payment stays until then, also after one decline and when nothing was sent. A doubt about a proven decline can still be closed, because the retry asks for that; an item that says "declined" is then opened in its place, in the same transaction. This amends S-5 and S-6 | Closing it by hand: nothing would show the payment |
| Q-6 | Once the hold of an ended payment is said to be charged, no other card is held and no other hold is charged for that job. Asked at the button and in the claim, with that payment locked | An item on the second payment only: it stops nothing |
| Q-7 | The strict rule for a payout that failed (G-COM-005-19) holds for a kept answer only when the last one is a "no". Every attempt must still have answered, and every payout that was made must have failed | Dropping the strict rule: a "no" says nothing about an earlier attempt |
| Q-8 | A call sent once whose answer is only kept has answered for itself, so the payout may be started again | |
| Q-9 | When the provider confirms a request that cannot be recorded, and the item of the request says that nothing was taken, a second item says so | Changing the kind of the first item: a kind is fixed (D-5) |
| Q-10 | After the review of `36ada2dd9`: a report that names only the hold of an ended payment locks that payment and opens an item on it, so that staff see why the new payment is refused. All reports that name only the hold share one open item; a report that names the request of the charge opens its own. Added 2026-12-28 with #910: a dispute that names the hold does the same, and the last open item of such a payment cannot be closed (`REQUEST_STUCK`). The page of a payment without a hold says what is true for every way it got there: nothing is held and Fixora has recorded no charge | Only a register entry: staff would see a refusal without a cause |

**Tests,** on real PostgreSQL with the scripted provider: `repeat-window.integration`, `ended-charge.integration`, and the tests named in the table of box 4.

**Expectations that changed:** the two tests that showed the limits of G-COM-005-32 and G-COM-002-32 now show them solved. In `capture-retry.integration`: the item of a declined charge cannot be closed by hand any more (four tests), closing a doubt about a proven decline now leaves an item that says so (two), and a second try that was never sent keeps its item after seven days. In `closed-charge.integration`, a read that shows the hold as cancelled is no longer in the list of reads with nothing to confirm.

**Limits.** What a real provider does after 24 hours, and with a hold it let lapse, is not known (sandbox run). A charge that was already sent when the news of Q-6 comes cannot be stopped. A raise that is too late has no record to ask: a person looks at the hold.

# Box 4: the ways out for a payment that no command could move (2026-12-28)

Tier HIGH, test money only. **Recommended option taken under the part-owner's standing instruction, 2026-12-28**; he may overrule it. It follows founder direction 3 (authorized work and materials are protected once work starts) and direction 5 (authority, reason, audit, no duplicates). The rules are in `docs/04-domains/07-commerce.md`, amendment of that day. Migration 0169.

**Example.** The hold is $300. The technician used $80 of parts, and then the job ended. One staff member proposes $80 and names the recorded part. Another one confirms. The card is charged $80 once, and the provider frees the rest.

| Case | Before | Now |
| --- | --- | --- |
| Work was started and not completed (also when the payment ended first, or the work was then paid with another card) | An alert that could be closed after seven days, and no command | The alert stays until staff decide, once: `FreeKeptHold`, or `ProposeKeptHoldCharge` and `ConfirmKeptHoldCharge` by another person |
| The provider answers a release with "it was charged" | The payment stayed `VOID_PENDING` for good | `READ`, then `CONFIRM`: the charge is recorded and can be refunded |
| A release never reached the provider, and the work was completed | The same | A `READ` takes the release back, and the work is charged at the agreed price |
| A false report that the hold of an ended payment was charged | No card could be held for the job again | `READ` by one person, `CONFIRM` by another. Never after a dispute |
| The kept hold of an ended job was reported as charged or disputed: before staff decided, or when that stopped a decided charge | Nobody could free it, charge it or record the charge | `READ` by one person, `CONFIRM` by another. A real charge is recorded as it is; a false report is set aside, and staff decide as usual. Never set aside after a dispute |
| A charge was held back because the job was taken back, and the completion of the work was saved a moment later (G-COM-002-27, the opposite order) | Finished work that no command could charge | `RetryDeclinedCapture` charges it at the agreed price, once |

| # | Decision | Rejected |
| --- | --- | --- |
| W-1 | One open decision for each payment, held by a unique index, beside the lock on the payment | A check in the code only: two staff at once could both pass |
| W-2 | The database holds the limit too: the amount is above zero and at most the limit, which is at most the hold. The approved price is read at the proposal, at the confirmation and shown to both | An amount suggested by Fixora: nobody decided how to value unfinished work |
| W-3 | All other domains are asked again just before the send. Completed work or an open problem report takes the charge back; an answer that is missing sends nothing | Trusting the confirmation: it can be minutes old after a failure |
| W-4 | A lost answer keeps its decision open. A new decision is possible only when every earlier charge certainly took nothing | A second charge after "unknown" |
| W-5 | The evidence is the id of a photo, a recorded part or a visit of this very job. Commerce keeps the kind and the id only | A free text: nobody could check it |
| W-6 | The proposer's words stay in the audit record. The second person reads them there, and that reading is recorded | A copy in a Commerce table, which may hold no free text |
| W-7 | No payout follows from such a charge (invariant 5: the work is not completed). The company sees the decision, and that it is not a payout (since 2026-12-29 without an amount: OD-W6-20 option A) | Paying the company by a rule nobody decided |
| W-8 | A charge that Fixora never asked for is recorded without a fee, because nobody knows whether one was taken | A guessed fee |
| W-9 | The homeowner sees the charge also when nobody is on the request any more, or a new job took its place. The payment page asks each ended work order for it | Showing it only while a technician is assigned: the person charged would not be told |
| W-11 | The decision ends with the ordinary charge, also when that charge follows a declined decided one. What the homeowner and the company are told is read from the real charge first, and from the decision only while there is none (review of `8e287d54a`) | Ending the decision to free the hold when a charge is found: the record of what staff decided would say something that did not happen |
| W-12 | A decided charge is not sent once anything says that the hold was charged, or it is disputed. The last look is under the lock of the payment, which a report about the hold takes too | Asking the other domains only: they do not know what the provider reported |
| W-13 | A charge that only a report tells of is recorded with the amount the provider shows, also when it is less than the hold, without a fee and without a payout | Only exactly the held amount: a smaller charge would stay without a way out |
| W-14 | Two different people settle such a report, also when it is true. The database holds that, and one recorded charge for each payment | A check in the code only; one person alone, as for a release the provider refused |
| W-15 | A report since the read refuses the confirmation, an older one does not: the provider's own record is newer, and two people looked at it | Every report ever counts: one wrong amount would close the way out for good |
| W-16 | The same two people settle every other payment that waits, when the provider's record and what was said before do not fit together, or a charge of an ended job has another amount. One rule for all requests (`readNeedsTwo`), kept with the read, so one person cannot confirm it afterwards | A command for each case; one person, as for a read that fits |
| W-17 | (Replaced 2026-12-29 by O-1, last part of this file.) A charge of another amount is recorded only where the job ended (G-COM-005-16 keeps the rest) | Recording it for completed work too: it would decide what the company is paid |
| W-18 | A release found done after a lost answer, while something said that the hold was charged, is closed with a person, and the hold itself is read | One person's confirmation: it set the report, and a dispute, aside |
| W-19 | Another hold than the payment's own that was said to be charged stops every confirmation | Letting two people set it aside: they read this hold, not that one |
| W-20 | The homeowner's page keeps the payment of an ended or earlier job in every outcome once a card was held: charged, asked, held, freed, ended, or checked by a person | Showing it only for unfinished work: it left the page as soon as staff recorded an outcome |
| W-21 | The hold has one record at the provider, so its requests share one answer: only the newest read of any of them is confirmed, and a charge that a read showed counts for whatever amount until a newer read or two people settle it | Each request on its own: two reads could say two things about one hold |
| W-10 | A charge that was closed before it was ever sent counts as "took nothing", as an answer "declined" does. So the existing retry is the way out, with all its checks | A command of its own for a very rare case |

**A visit that staff ended after "on the way"** (#980) is the first case too, also when the job was only taken back and somebody else was sent. The new work order has its own payment, and the homeowner's page shows the earlier charge.

**Tests,** on real PostgreSQL with the scripted provider: `kept-holds.integration`; the records in `job-records.integration` and `part-b.integration`; the routes in `commerce-matrix.integration`, `staff-routes.test` and `commerce.test`. In the browser, on answers checked against the published contract: Operations `kept-hold.spec`, homeowner `ho-013-payment-states.spec`, company `con-010-payouts-states.spec`.

**Rules broken by hand once, each caught** (`kept-holds.integration`):

| Rule removed | Test that failed |
| --- | --- |
| Who may decide: a member of the company is let through | "never by or for the homeowner or a member of the company" |
| One person confirms their own proposal | "the second person: never the same one, but where the exception for test surroundings allows it" |
| The limit is the hold alone | "never above the hold, nor above the price the homeowner approved; zero is not a charge; all of it is" |
| Completed work, an unknown start, an open problem report: each let through | "%s: neither proposed nor, when it came later, confirmed" |
| The record is not looked at again at the confirmation | The same test, "the photo was taken away" |
| A hold that was said to be charged | "a report that the hold was charged, or a dispute of it, stops it" |
| A second open decision | "one open decision: a second proposal and a release wait until it is taken back" |
| The proposal is not read again under the lock | "the work is completed while the proposal waits: the ordinary charge wins and the proposal ends" |
| Nothing is asked just before the send; or the problem report is left out | "... between the confirmation and the send: nothing is sent, the hold stands and the decision ended" |
| The whole hold is sent instead of the decided amount | "proposed by one, confirmed by another: exactly that amount, the fee on it, and the case is closed" |
| The alert stays after the charge | The same test |
| A release that the provider answered with "it was charged" is taken back (the rule stands in two places; both removed) | "the work was completed meanwhile: the release is not taken back, so nobody charges the hold a second time" |
| False report: the same person confirms | "one person reads it, another confirms: a new card is held and charged" |
| False report: a dispute is set aside | "never when the charge was disputed, nor when the read shows a charge or nothing" |
| False report: a newer one does not count | "a report after the read refuses the confirmation ..." |
| A charge that was never sent does not count as proven | "G-COM-002-27, the opposite order: ... is asked for again" |
| "It was charged": a report that disagrees does not count | "a report of another amount that names only the hold, before the read: not booked" |

After the review of `8e287d54a`, each written first and failing (F), or a rule that had no test (N):

| Rule removed | Test that failed |
| --- | --- |
| "Charge again" leaves the decided charge, or a newer proposal, open (F) | "a decided charge was declined, the work was completed and charged again in full: ..." |
| The real charge does not come before the decision, for the homeowner; for the company (F) | "staff freed the hold and the provider had charged it: the homeowner is told the real charge, the company only that there was one" |
| A charge a person looks at is told as going on (F) | The first of these two |
| News that the hold was charged, or a dispute, just before the send does not count (F) | "... between the confirmation and the send: nothing is sent, and a person has it" |
| The payer or a company member sees the records and the proposal (F) | "the payer, or a member of the paid company, sees neither the records nor the proposal and its words" |
| Confirming without an open item; confirming after the hold was replaced (N) | "confirming: the hold must still be kept, and must still be the one the proposal is about" |
| "Not known" about problem reports counts as none (N) | "nobody can say whether a problem report is open: neither proposed nor confirmed" |
| A raise without an answer does not count (N) | "a raise of the hold whose answer was lost: nothing is charged while nobody knows it" |
| An ended payment of the job that was reported as charged does not count (N) | "an ended payment of the same job is reported as charged: the kept hold is not charged as well" |
| Freeing the hold of an ended payment that was reported as charged (N) | "the payment ended meanwhile, and then its hold was reported as charged: ..." |
| A report about the request does not keep a decided charge from being taken back (N) | "a report about the request itself: a decided charge is not taken back any more, although the work was completed" |

Two things were found this way and corrected: a report that named only the hold, with another amount, did not stop the confirmation of a charge; and a check for a dispute of another payment could never matter, because the database allows one payment of a job at a time, so it is gone.

**Expectations that changed**

- `hold-release.integration`: "never once a release was sent, also when it did not reach the provider" now says that it is taken back when the provider certainly did nothing. A newer read that shows the hold as charged now uses another amount than the hold, because the held amount can be confirmed.
- The table of state changes has 18 rows and 15 arrows (16 and 13 before). Retention and schema counts: 13 migrations and 33 tables of Commerce.
- `contractor-payouts.integration`: the answer has one field more, `unfinished_jobs`. The route matrix has 38 rows (33 before), and the list of commands that start work after the commit has two more.
- Operations: a release that the provider answered with "it was charged" now offers a check, where the page said before that no button helps. The words of `SECOND_PERSON_NEEDED` and `HOLD_NOT_RELEASED` name the new commands.
- Architecture test: the list of reads between domains has two more, Commerce to the job's records and to its visits. The graph still has no circle.
- Worker `commerce-held-report.integration`: the report of what stays after an erasure names 33 tables (30 before). It still equals every table of Commerce.
- API contract test: 8 money amounts in the document (5 before), all in the one approved form.
- Operations `charge-again.test`: "charge again" is also shown after a charge that Fixora held back and never sent (`NOT_ASKED`), because the server can accept it now.
- Homeowner `load.test`: a request that nobody works on asks for its work orders too (two calls, one before), and the list of work orders also names the earlier ones.

- `kept-holds.integration`: the payer's own look at the options no longer answers a proposal with a refusal; it answers none. "read, confirmed, recorded once ..." also expects that the homeowner is told of that charge.
- `UnfinishedWorkCharge.charged_for` can be null, and the company's list has one more outcome, `BEING_CHECKED`. Both are new in this change, so no client is older.

The checks before an ordinary first charge (G-COM-005-24) are the last part of this file. A kept hold that was reported as charged is built: W-13 to W-15.

The kept hold that was reported as charged, each rule broken by hand once (`kept-holds.integration`, "the kept hold of an ended job was reported as charged"):

| Rule removed | Test that failed |
| --- | --- |
| The same person may confirm a real charge | "never one person alone, nor the homeowner, nor a member of the paid company: neither reads nor confirms" |
| A report since the read counts | "a report since the read of ...: read once more first" (two) |
| The open decision ends | "reported after the second person confirmed ..."; "a proposal that waits is over ..." |
| Only while the hold is kept; only when something was reported | "nobody asks this way without a report" (while the job goes on: last part of this file) |
| Not while a charge, or a raise of the hold, is unclear | "a charge whose answer is lost ..."; "a raise of the hold whose answer was lost: nobody asks yet" |
| Never more than the hold | "only the read the second person saw, and never one that shows nothing or more than the hold" |
| A confirmed charge is no confirmed "not charged" | "the database itself: never the same person twice, and one recorded charge for each payment" |
| Reports from before a confirmed read do not stop a new decision | "the same after a decided charge was held back: another one can be decided" |
| The homeowner is told; the company is told | "...: one asks, another confirms, and it is recorded without a fee or a payout, then refunded" (two) |

Expectations that changed with it: the table of state changes has 20 rows and 16 arrows (18 and 15 before); a read of a charge of a hold that still stands says so (`{ found: false, holdStands: true }`, only `found: false` before); `reported_charge` has two more fields; the retention list has one more class. The homeowner's words for a charge nobody decided lost the clause "Fixora asked the card provider to free the amount held on your card", because it is not true for a kept hold.

## Every payment that waits (2026-12-28)

What becomes of a payment that no answer settled, for everything the provider can show and everything that was said before. `kept-holds.integration`, "every payment that waits", runs each cell on real PostgreSQL: one person reads, another one confirms, staff close what they may close. It checks the amount, the fee, the payout and the number of calls to the provider as well. "Waits" always means: with an open item that nobody can close away.

| The payment | Hold still there, later lapsed | Gone | Charged as asked | Charged, less | Charged, more | Shows nothing |
| --- | --- | --- | --- | --- | --- | --- |
| A hold of another amount than asked | Ended | Ended | Recorded (A) | Recorded (A) | Recorded (A) | Waits (C) |
| A kept hold; the job ended after a start | Staff decide | Staff decide | Recorded | Recorded | Recorded (B) | Waits (C) |
| A hold that was said to be charged before the job was called off | Staff decide | Staff decide | Recorded | Recorded | Recorded (B) | Waits (C) |
| A charge for work that goes on or was completed: declined, or its answer lost | Ended | Ended | Recorded | Recorded (A) | Recorded (A) | Waits (C) |
| A charge that staff decided: declined, or its answer lost | Staff decide | Staff decide | Recorded | Recorded | Recorded (B) | Waits (C) |
| A hold that Fixora asked to free: refused, answered as charged, or its answer lost | Freed | Freed | Recorded | Recorded | Recorded (B) | Waits (C) |
| A payment that ended without a charge, and a charge was reported since | Ended | Ended | Recorded (A) | Recorded (A) | Recorded (A) | Waits (C) |

The table is the same when nothing was said before, when a charge of that amount was reported, and when one of another amount was reported; the kept hold and the ended payment are in question only after such a report. After a **dispute** the first two columns wait too (D), and the others stay as they are.

Why a cell waits, and what a mark means:

- **(A) Recorded since 2026-12-29 (G-COM-005-16), and the company's pay waits.** Two people record what was charged, without a fee and without a payout. What the homeowner authorized stays the measure: what is above it is owed back and leaves by a refund. What the company is paid is not settled by it; a named owner decides that.
- **(B) More than the hold.** Recorded as well: the money was taken, and only what is recorded can be given back.
- **(C) The provider shows nothing.** Nobody can know, so nobody records anything. A later read can show it. One exception, open to staff on purpose: the provider declined the charge and nothing says that the card was charged, so the same charge may be tried once more.
- **(D) A dispute is never set aside,** because only a charge can be disputed. Once the provider shows the charge, it is recorded and the dispute is joined to it.

**Box 4 is not ticked with this.** The box says: "Each exception kind is resolved by the fallback through commands only." Every cell in which the provider's record is clear has a command now. What is left waits because nobody can know (C), or because a dispute speaks against the record (D); a later read settles both. A first hold, a raise and a refund of which the provider shows nothing are G-COM-002-16, a change of its own. The reviewer of the completing pull request judges the box.

**A first hold whose answer was lost** is not in the table, because Fixora does not know the hold yet. Shown as held as asked, or as not held, one person confirms it. When the provider shows nothing, for example because the request never arrived, it waits (C) until two people end it (G-COM-002-16, built 2026-12-29, last part of this file; the same for a raise, a charge and a refund). Until then the homeowner reads "Waiting for the card provider" and is offered nothing.

**One person is enough in one case.** A read shows a charge, a newer read of the same request shows that hold gone, and nothing else ever said that it was charged: then one person's confirmation ends the payment. The newest record of the provider answers the older one, and no report or answer speaks against it. A charge that was shown under another request of the hold, a report, an answer or a dispute still asks for two people.

Beside the table: a report or an answer that names **another** hold as charged stops every confirmation, ~~and so do two tries with different fees, when the provider's record names no fee that fits one of them (G-COM-005-21)~~ (since 2026-12-30 two people record such a charge without a fee, F-5). A report that arrives while the job goes on is given to a person by the regular check of unmatched reports, and the hold is not charged until two people settled it (G-COM-005-24, last part of this file).

**Open, each blocks live keys** (register G-COM-004-1, checklist Z-100): the approved words and the legal side of the charge for unfinished work; a message to the homeowner; how the company is paid for it; the support line that takes an objection. **Only the provider's sandbox can show:** that a charge below the hold frees the rest; the answer to a release of a charged hold; a refund of a charge that carried no Fixora fee; what a read shows for a cancelled hold.

## A charge of another amount, for work that goes on or was completed (G-COM-005-16, 2026-12-29)

Tier HIGH, test money only. **Recommended option taken under the part-owner's standing instruction, looked at again before live keys.** No pay rule is made here: two people record a fact, and the company's pay waits.

| # | Decision | Rejected |
| --- | --- | --- |
| O-1 | Two different people record exactly what the provider shows as charged, for every payment that waits and for one that had ended. One asks, another confirms that read; the rules of points 4a and 4b of the Commerce amendment of 2026-12-28 hold | Leaving it blocked: nothing could be refunded, because only a recorded charge can be |
| O-2 | What the homeowner authorized is the measure. What is above it is owed back, and it leaves only by the ordinary refund | A refund that starts by itself: money would move without a person's decision |
| O-3 | Charged less than authorized: recorded, and nobody is charged again by Fixora | A second charge for the rest |
| O-4 | No fee and no company share is recorded, so no payout can follow, also after a refund. The company sees that its pay waits, and staff read that the commerce lead decides | A share from the wrong amount, or from the approved price: both are pay rules that nobody agreed |
| O-5 | More than the hold is recorded too | Refusing it: the money that was taken could not be given back |
| O-6 | A payment that had ended while a newer one of the job stands is recorded beside it (`beside_live`), owed back whole. It can be refunded or disputed there, never held or charged. The database keeps one payment for each job that can still be held or charged | Ending the newer payment: the homeowner agreed to that one |
| O-7 | The newer payment is not charged until all of the earlier charge was given back for certain: by confirmed refunds, by a dispute that the bank decided for the homeowner (O-10), or both. A refund that is unclear counts as not given back | Trusting a refund that was only asked for: the homeowner could pay twice |
| O-8 | When both could happen at once, a new payment and the recording as the job's own, the database lets one of them through; pressed again, the charge is recorded beside | A check in the code only |
| O-9 | What the charge is for follows what became of the job, asked before any lock, never Commerce's own items or decisions. The regular check asks again and corrects `ENDED` and `APPROVED_PRICE` into each other, with an audit record. An unknown job refuses (`JOB_UNKNOWN`) | Taking an open item about a kept hold as "the job ended": the work can be completed after that, and a review is confirmed only once, so the wrong answer stayed for good |
| O-10 | A dispute that ended `LOST` counts exactly the disputed amount as given back; `WON` or an inquiry leaves it owed and opens the ordinary refund again, with every rule. Until the outcome is clear, nothing moves | Only a refund releases the newer payment: after a dispute nothing could move any more, whatever the bank decided |
| O-11 | When the newer payment was charged before the earlier charge was found, its payout is not held, and other words are shown | Holding it: the company did that work, and that charge was an ordinary one |
| O-12 | A dispute report that came before its charge was recorded counts until the regular check joined it, also when its item was closed with the recording | Counting it as dealt with: a refund could leave beside money that the bank gives back |
| O-13 | A report that was never recorded as a dispute (the rules refused it, or its receipt is gone) leaves the charge undecided, whatever state the payment reads and also after its item was closed. The refund, its repeat, the claim just before the send and the newer payment all ask the same rule (`given-back.ts`) | Closing the item as the answer: one person's word would let money leave that the bank may have given back already |
| O-14 | What settles it, and two reports that contradict each other, is the staff check of the disputes at the provider. The provider's list now names each amount, and what it shows as lost in all is kept (`commerce.dispute_check_returns`). It counts only when the list has every known dispute, all ended, no item about one is open, and no report came after the check | A second person who only confirms what the first one says |
| O-15 | Whoever asked for that check, or closed an item about the dispute, neither asks for the refund nor repeats it | One person alone deciding that money leaves |
| O-15a | Once there is a check, only the latest one decides, also against reports that agree with each other, as for a payout. A check that could not be read leaves the charge undecided until somebody checks again | The reports as the answer when the check does not settle it: the provider may show a dispute that nobody reported |
| O-16 | G-COM-005-34: O-13 to O-15 hold for every charged payment that does not read `DISPUTED` and of which the provider confirmed a dispute report. An ordinary payment that reads `DISPUTED` keeps its rule, no refund | A second set of rules for ordinary payments: two answers to one question |
| O-17 | Of such an ordinary payment, a list read to its end that shows no dispute settles it: nothing was given back. Without that way out a report made by mistake would block the refund for good. It settles nothing once a report said that the bank took the money, or an earlier check may have shown a loss: the provider keeps ended disputes in its list, so an empty one then contradicts what is known | Closing the item as the answer (what G-COM-002-26 allowed until now) |
| O-18 | Once staff asked for a check of such a payment, its payout goes only when the latest check says that nothing was given back. An item names the payout while it waits and stays until then | Letting another person release it after the item was closed: the check already said why not |
| O-19 | G-COM-005-34 (b): when the provider's whole list never shows a dispute that was reported, the highest reported amount of each stays aside, and an ordinary refund of the rest can go, asked for by another person than the one who checked. No new command and no table: it is worked out from the reports and the check | A person who says how the dispute ended: nobody at Fixora can know it, and money could leave twice. Taking the amount as given back: a newer payment would be charged although the homeowner may not have it |

**What each one sees.** The homeowner: what they authorized, what was charged, what is still owed back (only a confirmed refund lowers it), and whom to ask; no date is promised, and no new card is offered while an earlier charge is owed back. While a dispute is undecided no refund is announced. The company: "Pay on hold" for that job, without the amounts. The technician: no payout yet, as before. Staff: the same amounts, the refund, and that the pay waits for the commerce lead.

**Tests:** `ended-charge.integration` (the charge beside a newer payment, the refund that is unclear, the race, every ending of a dispute, several earlier payments, a newer payment charged first), `dispute-result.test`, `kept-holds.integration` "every payment that waits", `other-amount-schema.integration` (the constraints themselves, two sessions at once), `contractor-payouts.integration`; in the browser Operations `kept-hold.spec`, `ho-013-payment-states.spec`, `con-010-payouts-states.spec`.

**Open, blocks live keys:** what the company is paid after such a charge; a refund of another amount (its own change); the wording; the proof with the provider's sandbox. A dispute whose check keeps showing it as open, or not at all, leaves the charge undecided: tell the commerce lead. Disputes of an ordinary payment that was partly refunded are O-16 and O-17 (tests: `dispute-facts.integration` "G-COM-005-34", `dispute-check.spec`).

## Which fee was taken, when a charge was tried with different fees (G-COM-005-21, 2026-12-29)

Tier HIGH, test money only; recommended option under the part-owner's standing instruction.

| # | Decision | Rejected |
| --- | --- | --- |
| F-1 | The read of a charge also keeps the platform fee that the provider's record names on it (`platform.payment_closed_call_fees`, migration 0176) | Asking again at the confirmation: a person confirms exactly the read they saw |
| F-2 | The try that was sent for the charged amount and asked for exactly that fee gives the rule of the split. A try for another amount says nothing, although another rate may have given the same fee | The newest try: it may have taken nothing |
| F-3 | A fee in the record that no try for the charged amount asked for: refused (`FEES_DIFFER`), also when every try was sent at the same rate. No fee in the record: refused only when the tries were sent at different rates; at one rate the charge is recorded by it | Recording the fee that was asked although the provider names another one |
| F-4 | The adapter reads the fee from the charge itself, and reads none when the balance transaction lists its fees and does not name exactly this one | The fee on the payment intent: a later try that failed may have changed it |
| F-5 (2026-12-30) | Where F-3 refuses, the read is kept for two people. Another person than the one who asked records the charge as in G-COM-005-16: no fee, no payout, the company's pay waits for a named owner's rule. Whoever closed an item about contradicting answers cannot confirm it, and since the same day not a charge of another amount either | Recording the fee that the provider names: no rule of Fixora explains it. Leaving the payment waiting for ever: the homeowner was charged, and could not be refunded |
| F-6 (2026-12-30) | A charge that staff had decided for an unfinished job, made exactly as decided, keeps its decision (the one whose request two people confirmed, not another of the same amount), so the homeowner is not told that nobody at Fixora decided it | Ending the decision, as for a charge of another amount, or of another request that the number had carried (G-COM-005-29) |

**Tests:** `closed-charge.integration` "two tries that carried different fees" (twelve), `kept-holds.integration` "tries for different amounts asked for the same fee ..." and "a decided charge that was made as decided, with a fee that fits no try ...", `calls.integration` "the platform fee of the charge is kept with the read ...", `answers.test`, `adapter.test`. **Open, blocks live keys:** the sandbox proof that the provider names the fee this way (G-COM-005-11).

## News before the first charge (G-COM-005-24, 2026-12-29)

Tier HIGH, test money only. Recommended option taken under the part-owner's standing instruction, looked at again before live keys.

**What was wrong.** The card is held and the work goes on. Something says that this hold was charged already: a report that names only the hold, or a dispute. The first ordinary charge was asked for and sent all the same, because only a second try, and the charge of a kept hold, looked for such news. The provider would most likely refuse it, but Fixora relied on that. Nobody could check the report either, and the homeowner still read "Nothing has been charged".

| # | Decision | Rejected |
| --- | --- | --- |
| N-1 | Every charge asks, at the button and again when the call is claimed, whether anything said that this hold was charged. The payment is locked first, as a report and a dispute lock it: the news is seen, or it comes after the send | Asking only at the button: the news can come in between |
| N-2 | A charge that is stopped this way is closed as not sent and stays with a person | Sending it later by itself |
| N-3 | The way out is the one of a kept hold, also while the job goes on: one person asks the provider, another confirms. Charged: recorded, with what was authorized as the measure (O-1 to O-4). Still on the card: the report is set aside, and the card can be charged. A charge that was already asked for stays owed, and an open item goes on saying so. Gone: the report is set aside and the payment ends, unless the job has ended: staff then decide | A way of its own, with other rules. Closing every item: nobody would be told that the charge is owed, and once the hold ran out nothing could end the payment |
| N-4 | The homeowner reads that a person at Fixora is checking the payment, and that no charge is recorded. A new total is not offered to be held meanwhile; the command refuses it, and a raise that was already asked for is not sent | Saying nothing: "Nothing has been charged" may be untrue |

A dispute is never set aside: when the provider does not show a charge, the payment waits. Until two people settled it the company's payout waits as well, because no charge is recorded.

**Tests:** `kept-holds.integration`, "news that the hold was charged, while the job goes on"; in the browser `ho-013-payment-states.spec`.

## A second refund only after a check at the provider (2026-12-29, its own pull request)

**Test money only; recommended option under the part-owner's standing instruction; looked at again before live keys.** Closes point 5 of G-COM-005-13, the open part of G-COM-002-23 and the send of the third case of G-COM-002-29.

**The rule in one line.** What a person saw at the provider counts, not the answer to a request.

| # | Decision | Why |
| --- | --- | --- |
| RC-1 | Before a further refund, every earlier one that was sent and is not recorded as paid needs a check: a staff `READ` of its request, together with the provider's whole list of refunds of the charge | A person looks, once per refund |
| RC-2 | A check is clear only if the request shows nothing paid and the list agrees with the refunds Fixora recorded, with the same reference and amount | Both are needed |
| RC-3 | It counts only if it began after the last moment the provider could still answer the request, and after the provider's newest report of a refund that nothing connects | No waiting time is invented; a later report asks for a new check |
| RC-4 | If the outcome was ever in doubt, another person than the one who checked asks for the refund. Only a refund whose one request the provider itself declined or rejected, with nothing ever saying otherwise, needs no second person. **Code holds the rule of two people, not the database** | Two people where a judgement is needed; an ordinary decline works as the decision of 2026-12-24 says |
| RC-5 | Asked again in the claim, just before the send. If it no longer holds, nothing is sent and the request stays open. The regular check tells a person with an item, and `SEND_AGAIN` sends it once the check is done; before that it is refused with the reason (`EARLIER_REFUND_NOT_CHECKED`) | News can arrive in between. The refund is still owed |
| RC-6 | A list that does not agree opens `PROVIDER_ANSWER_CONFLICT` and stops every further refund of the payment, also when the read itself found something, and also when a recorded refund is not there as recorded | A person must look at the provider |
| RC-7 | `READ` never sends a refund. `SEND_AGAIN` does, for an open request the provider did not take or that was never sent | A question must not move money |
| RC-8 | The checks are kept in `commerce.refund_checks` (migration `0172`), append only, and kept like the other money records until their periods are decided (OD-W6-14) | The rule needs who checked and when |
| RC-9 | A check replaces another one only if it began after the other was kept | Two people can ask at the same time |
| RC-10 | RC-6 is about the payment, not about the refund that was asked about. It ends only when a later list agrees, and then another person than the one who looked asks for the refund. When that refund is recorded as paid by then, its `READ` reads the list again and nothing else (`refund_list_operation_id` for staff), until two different people have seen it agree: one of them may be the person who asked for the refund that waits | Closing an item or confirming one refund says nothing about the others |

**The limit.** What may be refunded counts what Fixora recorded. That rests on RC-2, RC-6 and RC-10.

**Broken by hand (18), each restored.** For RC-4, RC-5, RC-6, RC-9 and RC-10: a test fails for each.

**Open, by area.**

- G-COM-005-13, point 1: only the sandbox run can answer it (Z-63).
- ~~A refund made by hand in the provider's dashboard stops every further refund of the payment. No command records it yet.~~ Two people record it since 2026-12-29 (last part of this plan, FR).
- ~~A refund paid with another amount than asked has no command.~~ Closed by the last part of this plan.
- **A recorded refund that later fails at the provider, or is not in its list:** a person has an item, and no further refund of the payment goes out. No command takes the recorded refund back yet, so it ends only when the list agrees again.
- A report of a refund that nothing connects asks for new checks on other payments too, because it cannot be told which payment it is about.
- A read that failed counts as a doubt, so a second person is needed from then on.
- ~~`READ` still sends a raise or a charge again.~~ Closed by the next part.

Tests: RC = `refund-checks.integration.test.ts`.

## A request that never arrived can be ended by two people (2026-12-29, its own pull request)

**Test money only; recommended option under the part-owner's standing instruction; looked at again before live keys.** Closes G-COM-002-16 for a first hold, a raise, a charge and a refund.

**The rule in one line.** One person asks the provider, another one confirms what it showed, and only when the request cannot arrive any more.

| # | Decision | Why |
| --- | --- | --- |
| NT-1 | A `READ` sends nothing, for every kind of request. `SEND_AGAIN` is an order of its own | A question must not move money. It completes RC-7 |
| NT-2 | `SEND_AGAIN` never sends a first hold | The homeowner enters the card again; a hold that comes days later surprises them |
| NT-3 | The proof is the provider's own record, one per kind: the customer's whole list of holds, the charge's whole list of refunds (each of them known to Fixora), the hold that still stands uncharged, or the hold that still has its earlier amount, also after an earlier raise | "Not found" by an id is no proof (ADR-0019 PC-5), and a search can lag behind |
| NT-4 | Only a read that began after the 23 hours in which Fixora may send the request, and after its last answer could come, counts (`TOO_EARLY`) | A late arrival is excluded by a limit that exists already. No new time is invented |
| NT-5 | Another person confirms exactly that read. The database holds it too | Two people where a judgement is needed; the check in the program alone could be passed by |
| NT-6 | Refused when anything ever said that the money moved, also after its item was closed (`REPORT_DISAGREES`) | Such a case has a way of its own: `CONFIRM`, or the open points above |
| NT-7 | The request is closed as one that took nothing, and no fact is invented for the provider | A later report still opens an item and stands in the way again |
| NT-8 | A charge or a refund that is ended this way opens a `PROVIDER_NOT_APPLIED` item. Asking for it again closes it; for a refund, one that covers its amount | It is still owed, and nothing else would show it |
| NT-9 | Reads can overlap. One counts only if it began after every read that did not prove it was kept, and a read that is kept after the two people were done opens an item when it shows something of the request. One that only proves nothing opens none | The same as RC-9. A read that shows nothing is no sign, and for a charge its item would stand in the way until the hold ran out |
| NT-10 | For a refund, the read's list of refunds counts as in RC-6 and RC-10. Once the request is ended, its `READ` reads the list again when a list did not agree or an unknown refund was reported since | No dead end, and no further refund on old knowledge |
| NT-11 | A raise is also ended when its hold is gone and was never charged. Its payment ends with it | Whether the raise arrived does not matter then. Otherwise no charge, no new card and no release was possible |
| NT-12 | The confirmation is read after the request's lock, in a statement of its own | A lock that waited sees the locked row as it is now, but another table as it was before |
| NT-13 | The homeowner reads that a refund did not go through and is still owed, until a later refund covers it or a staff member closes the item. Then, and while the bank decides a dispute, only that it did not go through | "Waiting for the card provider" was not true any more |
| NT-14 (2026-12-30, G-COM-005-46) | A first hold, or a new hold, that did arrive and that the provider shows as cancelled with nothing received is ended this way too. It must be the only one under the request's number, and the read keeps which one it was. A new hold leaves the earlier one and the payment as they were. When the number had carried another request, it proves nothing | It keeps nothing on the card, whether it ever held anything or not. Nothing had told of it, so the look at every hold was not offered and nobody could end the request. It is no decline, and none is announced. Only the customer's own list can show it, never a search of the whole account, which may be behind. For a new hold the read keeps the hold that it saw, and not the mark that ends a payment |
| NT-15 (2026-12-30, G-COM-005-46) | For a new hold in place of an earlier one, a hold that is reported after the look without naming a request refuses the confirmation, unless it is the one that the look showed as gone. When one was reported before the look, the homeowner's own list is read too, and the hold just seen as cancelled is no doubt in it | Such a report cannot say that it is about a new hold. Somebody who cancels the hold at the provider by hand causes exactly such a report, and it must not close the way out |
| NT-16 (2026-12-30, G-COM-005-46) | After the end, a report that says no more than that this very hold is gone (it failed, or it names no amount) opens no item and stops no new card. One that says it stands or was charged, or that names another hold, tells a person as before | It repeats what two people had seen. An item without news only kept the homeowner waiting |

**Broken by hand, each restored.** The first version said here that NT-4 to NT-6 were all held by tests. That was wrong: a review broke 24 rules, and 14 were caught by no test, because in a full case several signs come together and hide each other. Each sign and each time limit is now asked for alone (`not-taken.test.ts`), and the rest in the full cases. 34 rules were broken again, one at a time, and a test fails for each.

**Open, by area.**

- A raise that did arrive, but whose answer and report were both lost, stays open until the provider reports it or its hold ends. **It cannot happen today (2026-12-30):** raises are withheld in every environment by reviewed code, a raise is refused before anything is sent, and approved extra work is held with a new hold, which is looked for by its operation id among the customer's holds (not yet seen in the provider's test mode). The way out is built since 2026-12-30 (PE-4 and PE-9 below, test money). The cases that must be shown first are the condition for switching raises on (G-HO-013-H5-2).
- A raise that the provider **refused** because its hold is gone leaves the payment as it was. While the job goes on at the new price, nothing ends that payment yet: the hold is not charged, and no new card is asked for.
- A payout that never arrived has its own rules (G-COM-005-9, G-COM-005-19). The same pattern can serve it.
- ~~A refund paid with another amount than asked, or shown under a reference that another refund holds.~~ Closed by the next part.
- Whether the provider's lists are complete after 23 hours can only be seen in its sandbox (Z-63).
- After an incident the provider may still make something later (ADR-0021, amendment of 2026-12-29). Fixora sees it only once it is reported.

Tests: NT = `not-taken.test.ts` and `not-taken.integration.test.ts`; in the browser `never-arrived.spec.ts`.

## A refund that the provider shows otherwise can be settled by two people (2026-12-29, its own pull request)

**Test money only; recommended option under the part-owner's standing instruction; looked at again before live keys.** Closes G-COM-005-17, the refund part of G-COM-005-20 and point 6 of G-COM-005-13.

**The rule in one line.** Fixora records what the provider shows, never what somebody types, and the limit for further refunds counts exactly that.

| # | Decision | Why |
| --- | --- | --- |
| RS-1 | A `READ` of a closed refund also keeps a refund that the provider paid with another amount than asked | Before, it was only "nothing", so nobody could act on it |
| RS-2 | Another amount, or exactly the asked one while a report or an earlier answer said something else, is recorded by two people: one asked the provider, another one confirms exactly that read. The database holds it too | A judgement which of two answers is right |
| RS-3 | Exactly the asked amount, and nothing says otherwise: one person, as before | Nothing to judge |
| RS-4 | Two people also need the provider's whole list of refunds from the same read | The other word may be about a second refund |
| RS-5 | Refused when a report since the read says something else, or a newer read exists | Only the newest fact counts |
| RS-6 | The refund keeps what was asked and what was given back. Everything that counts money uses what was given back: the limit, the payment's state, the event, the comparison with the provider's list, the homeowner's page | Then the rest may go, and never more than was charged |
| RS-7 | More than was charged, together with every other refund, is never recorded | Fails closed; a person has the item. The whole charge, given back for a part of it while nothing else was given back, cannot be recorded either: no arrow leads from charged to fully refunded in one step (OD-COM-003-01). The page then offers nothing to confirm; the item stays, and the commerce lead decides |
| RS-8 | A refund that the provider shows as paid under the reference that Fixora recorded for another refund took nothing of its own. Two people end it with `CONFIRM_NOT_TAKEN` (rules NT-4, NT-5, NT-9 and NT-10) | One refund at the provider is one refund here. Money went back once |
| RS-9 | The same way ends a refund that was sent more than once and then declined, when the list shows no paid refund that Fixora does not know | The decline says nothing about the first try; the provider's own list does |
| RS-10 | From then on that reference says nothing about the ended refund. News under any other name still opens an item and stops every further refund | Otherwise the ended refund would stay in doubt for good |
| RS-11 | While a refund paid with another amount waits to be confirmed, its item cannot be closed by hand (`CONFIRMATION_WAITING`), as for one paid as asked | Before, closing it was the only way on. Now it would hide money that went back |
| RS-12 | A declined refund is owed as well, and the payer reads it (`not_paid`), until it is paid, covered or closed. Not while the provider last showed it as still on its way. During a dispute the payer reads that nothing is promised; staff still read that it is owed | Before, an owed refund that was sent again and declined looked as if it were still coming |
| RS-13 | An item names the refund that it is about (`refund_id`, staff only) | A second refund that only waits must not read as owed |
| RS-14 | One rule says what is still owed for refunds that were not paid (`refund-cover.ts`), for the payer's page, the staff page, the items and the commands. A refund that is asked for while others are owed goes against them, the oldest first, and no amount counts for two of them. One that is sent again is paid for itself: it takes the place of an earlier one only as a whole, as it did while it was owed (independent review, 2026-12-29). So one is covered by refunds asked for later that are paid or on their way and give back all of it; by a later one of at least the amount that was not paid either (then that one is owed); or when it was asked for in place of an earlier one that was paid after all. Staff read `covered`, and it cannot be sent again (`REFUND_COVERED`) | Two rules said two things: a refund given back by another one could be sent once more. And when each was judged by itself, one amount that was paid hid two that were owed |
| RS-15 | The item of a covered refund is not closed by itself; the page says to close it | A closed item counts as a person's check, and a cover that fails makes the refund owed again |
| RS-16 | A declined refund stops counting against what can still be refunded once paid refunds gave all of it back, or gave back a part and the one that is asked for now gives the rest. One of which nothing was given back goes on counting: it is sent again instead, or closed as not owed (RS-19). It needs the proof that sending it again needs: declined at its only try, never said to be paid; and whoever closed a conflict about it cannot use this. It is read when staff ask for a refund (with a reason; the audit names it, `declined_refunds_given_back`) and once more under the payment's lock just before the send. Its record does not change | It counted for good, so an amount that is really owed could not go out any more. A step in which staff withdraw it was the other option: the record of 2026-12-24 says that a refund that was sent is never withdrawn |
| RS-17 | A later refund that was not paid and that a person closes as not owed stands in for nothing any more: the earlier one whose place it took is owed again. When the item of that one was closed meanwhile, a new one is opened. The same when the later one was never sent and is withdrawn | Otherwise the earlier amount would be owed and shown nowhere |
| RS-18 | When others gave back a part of a refund, the pages say what is left (`still_owed_amount`). It is not sent again then (`REFUND_PARTLY_COVERED`): staff ask for a new refund of the rest | It is sent again for the same amount only (record of 2026-12-24), and that would give back more than is owed |
| RS-19 | A declined refund that a person closed as not owed stops counting too, under the same proof as RS-16. Its record does not change, and it can still be sent again as long as nothing was given back in its place: then it counts | A refund that was too large and was declined kept the smaller amount, the one that is really owed, from going out (G-COM-002-29) |

**Broken by hand, each restored.** 37 rules, one at a time: 36 made a test fail. The one left compares the currency of a refund that the provider paid with another amount; it cannot fail while only USD exists.

**Open, by area.**

- Two refunds that were not paid can together read as more than the charge, when neither covers the other. What is really given back never is: the limit counts each time.
- When a refund that was asked for with one amount pays less (RS-2), only the two amounts on it say so. Staff ask for the rest as a new refund.
- Which owed refund a new one is for is a rule (the oldest first), not something staff choose. The sum that is owed is right either way.
- G-COM-005-13, points 1 and 4: only the sandbox run can answer point 1 (Z-63); point 4 waits for the charge's own rule (G-COM-005-16).
- ~~A refund that Fixora never asked for, for example one made by hand in the provider's dashboard, has no command. It stops every further refund of the payment.~~ Two people record it since 2026-12-29 (last part of this plan, FR).
- A recorded refund that later fails at the provider: built in the next part (G-COM-005-37).
- The other part of G-COM-005-20, a charge, and a fee that is not known (G-COM-005-21) have rules of their own.

Tests: RS = `refund-shown.integration.test.ts`; in the browser `refunds.spec.ts`.

## A refund that fails after it was recorded as paid can be taken back by two people (2026-12-29, its own pull request)

**Test money only; recommended option under the part-owner's standing instruction; looked at again before live keys.** For G-COM-005-37. Follows the part above.

**Seen in the provider's sandbox on 2026-12-29:** a refund was answered as paid and reported as failed more than a minute later. Until now the homeowner went on reading "refunded", and the amount could never be given back again.

**The rule in one line.** A report never changes the record; the provider's own record of that refund, asked for by one person and confirmed by another, does.

| # | Decision | Why |
| --- | --- | --- |
| RF-1 | While the last word is that a recorded refund failed, the homeowner reads that Fixora is checking it (`in_question`), never that the money went back, on every page that shows the payment | The money may not have arrived |
| RF-2 | Meanwhile no other refund of the payment is sent, and the item about it cannot be closed by hand (`CONFIRMATION_WAITING`) before the provider was asked | Otherwise it would hide a refund that never arrived |
| RF-3 | `READ` asks for exactly the recorded refund by its own reference. Any other answer (paid, pending, nothing, another refund) proves nothing | Absence is no proof |
| RF-4 | Another person than the one who asked confirms it (`CONFIRM`). The database refuses the same person twice, and lets a refund leave "paid" only with such a row about exactly that record | A judgement that makes money owed again |
| RF-5 | Refused when a report since the read says that it was paid, or a newer read exists | Only the newest fact counts |
| RF-6 | Then it is a refund that took nothing, with every rule that exists for one: owed, asked for again under the same checks, sent again (`RetryDeclinedRefund`), named by an item, covered by a refund that replaces it. The payment stands where its other refunds leave it | One set of rules, not a second one |
| RF-7 | It is owed since it was taken back. A refund that was paid beside it before does not cover it, and one new refund never covers two that are owed | The cover rule of RS-14 took every later refund for a replacement. Two refunds that both failed would have read as settled by one |
| RF-8 | "Paid after all" later opens an item, counts against the limit again and stops other refunds. A new read and its confirmation record it, not by the person who took it back. Beside a full replacement it can never be recorded above the charge | Never two refunds, never more than was charged |
| RF-9 | A dispute does not stop the record from being put right, and no refund is sent during one | The record must be true while the bank decides |
| RF-10 | Taking a refund back sets aside only what was said about that very refund at the provider. Reports, answers of the call and the provider's list that tell of another one still count against the limit; the item about it stays open, and none is closed while the list does not agree | Another refund may have been paid under the same request |
| RF-11 | No refund is asked for or sent while a recorded refund of the payment is said to have failed, whatever became of the alert (`EARLIER_REFUND_NOT_CHECKED`). Staff check it beside that refund, as in RF-3 | An alert may have been closed before this rule existed |
| RF-12 | While "paid after all" is open, the payer reads that a person checks the refund, not that the card provider is waited for | It is a person who settles it |
| RF-13 | Who may ask for the money again after two people settled a refund is one rule for both commands, OD-COM-002-05. It is not part of this change: it comes with the next one of this requirement, which keeps on the request who confirmed it. **Deadline:** before live keys | One rule in one place, not half of it here |
| RF-14 | An answer "paid" is not recorded once the provider reported that this very refund failed (`applyEstablished`): two people settle it | A repeat under the same id gives the first answer back unchanged (sandbox, 2026-12-29), so it may be older than the report. It was recorded as paid when the report named only the provider's refund and not our request |
| RF-15 | A refund that was answered as paid or pending, was never recorded, and failed afterwards is ended by two people with `CONFIRM_NOT_TAKEN`. The answer proves nothing then; a report that it was paid still does, and refuses it | It counted for good, with no command to end it |
| RF-16 | A repeated report that a refund failed opens no new item once two people settled that it took nothing, nor when it was received before the read that shows the refund as paid. RF-14 also holds for a kept report "paid" | It tells nobody anything new, and an open item stops every further refund |

**What the staff page does.** It names the refund that is in question, asks the provider with one press, and offers the confirmation only to a colleague of whoever asked.

**Open, by area.**

- If the provider never reports that a refund failed, or its report is lost, nothing here notices it (the check of all refunds of a payment would).
- Fixora sends no event that a published `REFUND_COMPLETED` no longer holds. No other domain keeps the amount today.
- A page that shows "refunded" and stays open does not ask again by itself. It shows the change when it is opened again.
- What the real provider does on a connected account (Z-63).

Tests: `refund-failed.integration.test.ts`; in the browser `refunds.spec.ts`; the homeowner's words in `payment-view.test.tsx`.

## A refund given back another way than to the card (G-COM-005-40, 2026-12-29, its own pull request)

**Test money only.** The recommended option, taken under the part-owner's standing instruction. Which way is allowed (for example a bank transfer or a check), and who does it, is an owner's rule and stays open; it is settled before live keys.

**Why.** The card provider can end up not returning a refund to the card. Sending it again does not help then, and the customer is still owed the money. Until now Fixora had no way to record that people gave it back.

| # | Decision | Why |
| --- | --- | --- |
| RO-1 | Fixora moves no money and asks no provider. It records what people did: the day, the amount, a reference and a reason | It must never look like a second way to pay out |
| RO-2 | One person writes it down, another one confirms exactly that record. It counts from the confirmation on, and never before. The database refuses the same person twice | Whoever says that the money went out does not also settle that it did |
| RO-3 | Only for a refund that was really sent, did not go through, and is still owed (`REFUND_NEVER_SENT`, `REFUND_NOT_OWED`), and never for more than is left of it (`MORE_THAN_OWED`). Commands look at that at both steps; the database holds the refund's own amount as the limit | Nothing is given back twice |
| RO-4 | It hangs on the refund that did not go through. That refund stays `REQUESTED`, the payment keeps its state, and no event is published | The provider returned nothing, and the record of the provider's refunds stays true |
| RO-5 | It counts against the charge for good, together with every other refund, whatever becomes of its refund. What is left is given back with a new refund, or recorded in the same way | Together never more than was charged, as far as Fixora can hold it. Not when the provider pays the refund out after all: then the customer can have more, and a person is told (RO-9) |
| RO-6 | It is money the customer has: it lowers what is still owed, closes the refund's item once all of it is given back, and holds the company's payout as a refund does | One set of rules for money that went back |
| RO-7 | Both steps make every check of `RefundPayment`: never the payer or a member of the paid company, no dispute that is not settled, no other refund without an answer, every earlier refund checked at the provider, a sign-in with two factors within 15 minutes. Whoever may not ask for the refund again (OD-COM-002-05) may not write one down | Otherwise it would be a way around them |
| RO-8 | A newer record takes the place of one that nobody confirmed (`OUTSIDE_RECORD_REPLACED`), or it is withdrawn (RO-13); a confirmed one is never changed or taken back | A typing mistake is put right by writing it down again, before it counts |
| RO-9 | "Paid after all" at the provider later records nothing by itself: it opens an item, and people settle it | Only a person can judge what is right then |
| RO-10 | The customer reads the amount and the day, and what is still owed. Staff also read the reference and both people | The customer must be able to check it |
| RO-11 | No way of paying back is asked for or named, and the page tells staff to use only one that was approved (Placeholder) | The rule is the owner's |
| RO-12 | While a record waits for the second person, no refund of that payment is asked for, sent again or sent, whatever its amount (`OUTSIDE_RECORD_WAITING`). It is looked at under the payment's lock, and once more just before a send. And no record is written while a refund of the payment is on its way (`EARLIER_REQUEST_UNDECIDED`) | Fixora cannot tell which money a refund would be, so people first settle the record |
| RO-13 | A record that waits can be withdrawn, with a reason, by whoever wrote it or by another person who may refund: also once its refund is not owed any more. The row stays and reads "withdrawn". A record is decided once: the database holds one decision for it | A wrong record must not hold refunds for ever, and nothing disappears |
| RO-14 | A record that nobody confirmed stays on the page once its refund is not owed any more, and says that it is not counted and that staff check what the customer got. Both refund forms name the record that waits, and name money that was given back another way | It must not vanish while a question is left |
| RO-15 | The customer reads that another refund is for the rest, once one is; only a refund that staff closed with a part left names the way to ask | Nothing is left to ask then |
| RO-16 | A refund that Fixora never asked for is not recorded while a record waits (`OUTSIDE_RECORD_WAITING`), and what was given back another way counts in its limit | Both can be the same money, and together never more than was charged. **Known limit:** one above what is left stays refused for good (G-COM-005-45; before live keys) |
| RO-17 | Money given back another way can also be written down after a refund made by hand was recorded that covers this one (G-COM-005-47). The most is what is still owed for it plus what only refunds made by hand cover of it; never what a refund that Fixora asked for covers, and never for one that a person closed while something was left. All of RO-1 to RO-16 holds as before | A refund made by hand does not tell what it was for, and the customer may have got both. Otherwise Fixora believes that less was given back than really was |
| RO-18 | From the confirmation on, that refund made by hand stands for the other refunds that were owed when it was recorded or are owed again since, the oldest first, and what is left of it for one that is owed again later. So in all the same amount is owed, whichever of the two is recorded first, as long as no refund that Fixora asked for was paid in between. Which of two owed refunds it stands at can differ | No new rule about money: without such a refund, the end that the other order already had. With one, the order can make a difference, and nothing that is owed is lost |
| RO-19 | When the refund made by hand fails later and its record is taken back, only what it still covered is owed again | The customer has the rest another way |
| RO-20 | The page says, before anything is typed, how much is still owed and how much a refund made by hand already counts for. Above what is still owed, it says to go on only if the customer got both, and does not say that Fixora owes that part | Nobody must write the same money down twice |

**Open, by area.** Which way is allowed and who does it. A confirmed record that turns out to be wrong has no command yet; the commerce lead settles it. A refund of which a part was given back another way still counts as a whole against the charge when a further one is asked for: too strict, never too loose (register G-COM-005-40). What becomes of Fixora's fee is G-COM-005-41, next part.
| RO-21 | The record of a refund made by hand is taken back, and what it covered is owed again, with an item, also when it covered only a part of a refund and a person had closed the rest since. The rest stays given up: it is not owed again, it is no room for a record, and neither is what another refund made by hand covers of it. A refund that was closed before the first one was recorded stays closed (FR-13). When another refund made by hand stands in for the one that failed and fails too, the same holds. When several fail, how the owed amount is shared between two refunds can differ from the order in time. In rare mixes of several such refunds the total can differ too, and also when a refund made by hand meets one that turns out paid after all: register G-COM-005-49, before live keys. One that was asked for anew, that a person closed as not owed and that gave its place back is not opened by a refund that fails: the earlier one is owed instead (RS-17). When a closed refund opens again is not right in every case yet: register G-COM-005-50, before live keys | Nobody said of the covered part that it is not owed; without an item it would be lost from sight. What a person closed comes back only by a new decision |

No migration was needed for RO-17 to RO-21: the database already holds a record to the refund's own amount.

Tests: RO = `refund-outside.integration.test.ts`, `refund-cover.test.ts`, `machines.test.ts`; the pages `refund-offer.test.ts`, `refunds.test.tsx`, `payment-view.test.tsx`; in the browser `refunds.spec.ts`.

## Fixora's fee after a refund that failed (2026-12-30, G-COM-005-41, its own pull request)

**Test money only.** Recommended option under the part-owner's standing instruction.

**The rule in one line.** Staff see what Fixora really kept of its fee, in the provider's own numbers.

| # | Decision | Why |
| --- | --- | --- |
| FE-1 | The fee is read from the provider, never worked out | A share that was returned does not come back by itself when the refund fails |
| FE-2 | It is read only with the provider's list of refunds, when a staff member checks a refund | That is when somebody looks, and it adds no new request to press |
| FE-3 | If it cannot be read, the list of refunds counts all the same, and the page shows the last fee it knows, with its time | The checks before a further refund must not depend on it |
| FE-4 | A reading is kept beside its check and never changed. The one that was asked for last counts | Two readings can overlap |
| FE-5 | Only staff read it. The payer and the company do not | It is about Fixora and the company, and the rule for the company is open |
| FE-6 | No payout, limit or refund uses it | Whether the company gives the share back is an owner's question |

**Open, by area.** Whether and how the company gives that share back: an owner's question, before live keys. The run against the provider's test mode is done by whoever holds that access.

Tests: `refund-failed.integration.test.ts`, `adapter.test.ts`, `testing.test.ts`, `refund-offer.test.ts`; in test mode the case "Fixora's fee of the charge beside its refunds".

## Whoever sets up a company's account does not pay it (2026-12-29, its own pull request)

**Test money only.** OD-COM-002-06, option B, taken as the recommended option under the part-owner's standing instruction. The final rule stays the owner's, before live keys.

**The rule in one line.** No one person both has a hand in where a company's money goes and sends it there.

| # | Decision | Why |
| --- | --- | --- |
| PP-1 | A staff member who starts a company's setup, goes on with an open one, repairs a lost one (confirms or asks again) or asks for another setup address never releases a payout of that company: not the first time, not after a failure, not again. The refusal is `PAYEE_SET_UP_BY_YOU`; any other permitted person can do it | Whoever has the setup address enters the bank account |
| PP-2 | The person is recorded before the provider is asked, in the same transaction as the request | The answer may carry the address, and a lost answer may still have reached them |
| PP-3 | Looking for a lost account does not count | It is a question only and shows no address |
| PP-4 | The database refuses it as well, for a release and for a repeat, as it already does when one person releases and repeats | The rule holds whatever command comes later |
| PP-5 | It holds for good and for this one company; there is no command to lift it | An address may work longer than anybody remembers it |
| PP-6 | The homeowner who pays for the job, should they also be staff, releases and retries no payout of it. Starting again and repeating refused that already | One rule for all four commands |
| PP-7 | Staff read it before they press: each of these forms says that another person will have to send the payouts. On a waiting payout the page tells everybody who cannot send it, beside the button; the server refuses that person (FIX-OPSW-008 D-9) | Nobody should be stuck without knowing why |
| PP-8 | The same thought for refunds (OD-COM-002-05): whoever confirmed that a refund took nothing does not ask for that money again, neither with a new refund nor by sending it again (`SECOND_PERSON_NEEDED`), until later refunds gave it back, also when it was the same refund sent again. The one who only asked the provider may. The page says so before the press | Confirming is the judgement; if it is wrong, the customer is paid twice |
| PP-9 | It holds in the other order too: whoever released a payout of the company, or sent one again, gets no setup address of it, starts none of its setups and repairs none of its accounts (`PAYOUT_SENT_BY_YOU`), and the database refuses it as well. Another staff member does it, and the page says so | Who sent money first and changes the account afterwards has both in hand just the same |
| PP-10 | A release and a setup at the same moment wait for each other (one lock for the company at the provider), and the one that comes second is refused | Neither may miss what the other one is still writing |
| PP-11 | Just before the money is sent, once in the check and once in the claim itself, Fixora looks again at who released and who repeated. If one of them counts as a person who set the company up, nothing is sent, an item says so, and another person starts the payout again | A record from before this rule may name one person for both |

**Already there before this rule.** The migration counts everybody who asked for an account. Who before it only repaired a lost account, or only asked for another address, is in the audit record and not in the new list. A person who both set a company up and released a payout of it before the rule is counted too; a payout of theirs that still waits is not sent (PP-11). No real account exists.

**Open, by area.** No number is invented here.

- **G-COM-005-35:** what Fixora learns when a company's bank account changes later, and what then happens to its payouts.
- **G-COM-005-36:** how many card setups and refused cards one person may have. To be counted, per person: card pages asked for, cards refused. The owner sets for each how many in which time, and what then happens (OD-SEC-002-01). Until then nothing is limited and no number is assumed.
- **A small team.** With only one or two people who can do both, a company's payouts may find nobody who may send them. They then wait and are not lost: each stays in its state, and its page says to those people why they cannot send it, who can, and to tell the commerce lead if nobody can. The way out is to give one more person the right to send payouts, or to let the same one person do every company's setup. The rule has no switch. **It can also stop the setup:** once everybody who may do both has sent this company a payout, nobody can start its setup, repair its account or ask for a new address (PP-9), until one more person gets the right to do it. **To send a payout again needs a third person:** not the one who released it, and not one who set the company up. Refunds need no third person (PP-8): the one who asked the provider sends the money. If that one also read the provider's list since, the one who confirmed reads it once more, and then the other one may ask. With one person only, neither the confirmation nor the refund is possible, and the refund stays shown as owed. Which people these are is the owner's choice (OD-COM-002-06, OD-W6-08).

**Refunds that fail later, in the provider's sandbox.** What a run showed about a refund that fails after it was accepted is recorded in ADR-0021, at RF-14 and RF-15 and at Z-63 and Z-72. Nothing in this part depends on it.

Tests: PP = `not-taken.integration.test.ts` (PP-8), `payout-repository.integration.test.ts` (the rows copied by the migration), `payouts.integration.test.ts`, `payee-onboarding.integration.test.ts`, `payee-account.integration.test.ts`, `payee-setup-address.integration.test.ts`.

## A charge that was sent more than once and then declined (G-COM-005-12 d, 2026-12-29, its own pull request)

**Test money only; recommended option under the part-owner's standing instruction; looked at again before live keys.** Box 4. It widens NT-1 to NT-10 by one case instead of adding a second way.

| # | Decision | Why |
| --- | --- | --- |
| DC-1 | `notTakenStanding` serves a closed charge whose own last answer is a decline that is not proven for every try | The decline says nothing about the earlier try that nobody answered |
| DC-2 | The proof is the hold: still on the card and not charged, read after the 23 hours and after the last possible answer (NT-3, NT-4) | A hold is charged at most once, so it answers for every try |
| DC-3 | A hold that was freed, ran out, was charged or is unclear proves nothing here | No new charge may come from it |
| DC-4 | Any report about the request, or of a charge of the hold, refuses the confirmation (NT-6) | Two words that differ need a person |
| DC-5 | Whoever confirmed does not also charge the card (`SECOND_PERSON_NEEDED`) | As for every doubt about a charge (OD-COM-002-05). The confirmation itself names the person, so it holds for every charge that two people ended, whatever kind of item showed it. It stands against a new request only: when a third person’s request has no answer, the confirmer may press “send again” for it, because that is the same request, under the same number, and not a second charge |
| DC-6 | The page says "the card was not charged", never "it never arrived" | The request did arrive |

Tests: NT, "G-COM-005-12 d"; in the browser `never-arrived.spec.ts`.

# Box 4: a payout whose reports contradict each other (G-COM-005-19, G-COM-005-26; 2026-12-29)

Tier HIGH, test money only. **Recommended option taken under the part-owner's standing instruction, 2026-12-29** (`docs/01-business/founder-decisions/owner-decision-2026-12-29-payout-outcome-by-two-people.md`); the owner confirms it before live keys. The rules are in `docs/04-domains/07-commerce.md`, amendment of that day. One new table and migration (`commerce.payout_outcome_reviews`), no new event, permission or route.

| # | Rule | Held by | Proven in `payouts.integration`, "two people settle a payout whose reports contradict each other" |
| --- | --- | --- | --- |
| PO-1 | One person reads, another one confirms exactly that read, once | The command, and the table's own checks | "found failed by one person and confirmed by another", "found paid ...", "two people who confirm at the same moment", "the kept check cannot be changed" |
| PO-2 | Neither pays for the job or belongs to the paid company | The command | "a member of the paid company and the payer neither read nor confirm" |
| PO-3 | The read confirmed is the newest of any request of the payout, and nothing was reported since | The command, with every request of the payout locked | "a report since the read, or a newer read, refuses the confirmation"; "an earlier request that a retry replaced" |
| PO-4 | "Paid" only with exactly the asked amount, exactly one paid payout, and no other request that may have paid | The command | "the provider shows it ...: nothing can be confirmed"; "the first payout is reported paid meanwhile" |
| PO-5 | After "failed" nothing is sent by itself; whoever confirmed does not start the retry | The rules of a retry | "found failed by one person ..." |
| PO-6 | An undecided request always has an open item that nobody can close away | `ResolveReconciliationItem`; `ReconcilePayments` | the same, and "the sweep opens one item, once" |
| PO-7 | A retry that was too busy may go out again under its own number, by a second person | `RepeatPayoutRelease` | "an ordinary failure, then the retry finds the provider too busy" |
| PO-8 | `FAILED -> PAID` only as two people found it, with the reference found paid; every other change of a recorded reference is refused | The payout's own guard in the database | "the database lets a failed payout take another reference only as two people found it" |
| PO-9 | Both requests and what became of them stay readable (`outcome`) | The staff view | "the payout takes its reference, both requests stay readable" |
| PO-10 | Two requests that may both have paid: nothing is recorded, or an item opens again | The command; `ReconcilePayments` | "both requests are shown paid"; "the later request is reported paid after the correction" |
| PO-11 | After the correction no retry goes out, also one already asked for | The requests' locks | "the correction and a retry at the same time"; "a retry is already asked" |

**Why the guard of migration 0144 changed.** It lets only a retry clear the payout's recorded reference, so a payout keeps the reference of its last request. When an earlier request is the one that paid, the correction would have recorded the failed request's reference as the paid one, or been refused. The new guard therefore lets `FAILED -> PAID` take another reference, and at the same time demands two people's confirmed check for every such move. The Commerce tables hold that the check names a request of this payout and the reference found paid. **What the database does not hold:** that this payout used the reference in an earlier request. The code holds that: a read asks only about the payouts named for its request and keeps only one of those as paid (test "a read never keeps a payout that was not named for the request"). The guard relies on the confirmed check. The provider call records are platform tables, and no Commerce trigger reads those.

**The account's whole payout list (second pull request, 2026-12-29).** The rows below cover a request that was sent more often than several payouts are named for it, and one for which nobody named a payout.

| # | Rule | Held by | Proven in `payouts.integration`, "the account's whole payout list" (P), and `calls.integration` (C) |
| --- | --- | --- | --- |
| PL-1 | Only a complete list counts; a named payout that is missing from it settles nothing | The read | C "a read of the whole list ..."; P "the provider shows %s: that proves nothing" |
| PL-2 | A payout belongs to the request when it is named for it or carries its operation id. One of the same amount that did not fail and carries no id settles nothing | The read | the same; P "PL-2: a payout of the same amount that was made by hand carries no request (%s)" |
| PL-3 | Two people, also for a stuck payout | The command, and the table's own checks | P |
| PL-4 | A list without a payout of the request is no proof that nothing was paid | The read | the same |
| PL-5 | The finding falls when the request is sent again or something is reported | The kept number of attempts and of reports | P |
| PL-6 | A payout named for this request whose own data names another request settles nothing | The read | C; P "a report names a payout for this request, and its own data names another one" |
| PL-7 | A "paid" report that names the request only in the payout's own data does not stop the read of the whole list; its payout must be in the list. This replaces, for the whole list only, the rule of G-COM-002-20 part 2 that nothing is read after such a report | The basis of the read | P ""paid" is reported and only the payout's own data names the request", "confirmed failed, then "paid" is reported ..." |
| PL-8 | The person who confirms is told how many payouts carry no request, did not fail and have another amount | The read keeps the number, the staff view shows it | C, P, the page tests |
| PL-9 | Nothing is settled within five minutes of the last moment at which the last attempt could answer | The read, on the database clock | C; P "asked right after the last attempt" |

**Read as written, this does not tick box 4.** Still without a command: a released payout that holds the reference of another one, one of another amount, two that were paid, one that a report names for this request and its own data for another, and a request that the provider's list does not show. Also a payout of the same amount that somebody made by hand in the provider's dashboard: unless it failed, it blocks the request for good, because it may be the one. Each stays blocked with an open item. All but the one that the list does not show need a rule of the owner.

## A raise or a refund that stays pending (2026-12-30, G-COM-002-16 and G-COM-002-33, its own pull request)

**Test money only.** Recommended option under the part-owner's standing instruction.

**The rule in one line.** Staff can ask the provider about a request that it answered with "pending", and a person confirms what the provider then shows.

| # | Decision | Why |
| --- | --- | --- |
| PE-1 | A refund is asked for by the provider's own number from its answer | The provider named it, so nothing has to be searched for |
| PE-2 | "Paid" and "failed" each wait for a person to confirm that read | A read is never applied by itself (ADR-0019 PC-5a) |
| PE-3 | A refund that failed ends its request as a report of it would, and it is still owed | The steps after it exist already: two people see that nothing was paid, then it is asked for again |
| PE-4 | A raise counts as made only when the hold names this very raise and keeps exactly the asked amount | The amount alone could come from another raise. The provider keeps no record of the raise itself, but writes its number on the hold when it succeeds. The test mode has to show that (G-HO-013-H5-2, R1 to R4) |
| PE-5 | The old amount proves nothing while the raise is pending | It may still be raised |
| PE-6 | A hold that is gone and was never charged ends the raise and its payment, by two people | Nothing can be raised or charged on it any more. Same steps as for a lost raise |
| PE-7 | A report that comes later is only compared | A raise that was confirmed is never recorded twice |
| PE-8 | An ended refund that was shown as pending once is also asked for by that number | Otherwise "not found" would hold back every further refund for good |
| PE-9 | A raise whose answer was lost is confirmed in the same way. When the hold names it, nobody can end it as never made, whatever amount is shown | Until now it waited until its hold ended |
| PE-10 | What a person confirmed from the newest read is in nobody's way, also when no report ever comes | Without that, the raised hold could not be freed, and no further refund could be asked for |

**What still waits.** A refund that the provider goes on showing as pending, or never shows clearly: an owner's question, before live keys. A first hold, a new hold, a charge and a release that were answered with "pending" are the next part (G-COM-005-44). A raise ends at the latest with its hold. A report that says "refused" about a raise that was already confirmed is kept, but opens no alert (an older rule). The provider we use never sends one, and no further raise or release goes out after it. The sandbox run is part of Z-63.

Tests: `pending-end.integration.test.ts`, `not-taken.integration.test.ts`, `read-offer.test.ts`, `refund-offer.test.ts`, `ask-words.test.ts`, `not-taken.test.ts`, `reads.test.tsx`.

## A hold, a charge or a release that stays pending (2026-12-30, G-COM-005-44, its own pull request)

**Tier HIGH, test money only.** Recommended option under the part-owner's standing instruction. The rules are in `docs/04-domains/07-commerce.md`, amendment of that day. One column is new, no action, state, event or permission.

| # | Decision | Why |
| --- | --- | --- |
| PH-1 | The hold itself is read, by the provider's own number from its answer, and only while nothing named another hold for the request | What became of one hold says nothing about another |
| PH-2 | What an answer means goes by the request. A hold that stands: made for a hold, nothing for a charge or a release. A charged hold: charged for a charge, never "made" and never "freed" | A charge and a release are read by the same number. A release must never be read as a charge, or the reverse |
| PH-3 | "Made" needs exactly the asked amount and has a value of its own, `hold_shown = MADE`. The finding stays `NOTHING` | For a read of a hold, `SUCCEEDED` means "the hold was charged". A version that does not know the column sees nothing to confirm |
| PH-4 | A hold that was never completed counts as no hold, like a cancelled one | ADR-0021: the homeowner is not there when the hold is asked for, and Fixora hands its key to nobody (tests in the adapter, and `sources.test.ts`). So nobody can complete it later |
| PH-5 | One person confirms exactly that read. A report, a dispute, a charge or an answer that came since refuses it | As for every read (ADR-0019 PC-5a) |
| PH-6 | A new hold that was made is recorded, then the earlier one is freed in the ordinary way. One that was not made leaves the earlier hold as it was | One charge and one release at the end, never two |
| PH-7 | A confirmed hold counts its days from the request, by Fixora's own clock | Counted from the confirmation, an old hold would seem chargeable for a week more |
| PH-8 | A confirmed hold of a job that has ended is freed by the regular check | No hold is left without an owner |
| PH-9 | A report that such a hold was made after all is never applied. It opens one item on the payment, and repeated reports share it. The same when the report names only the hold and not our request | Somebody would have acted at the provider by hand. Staff cancel that hold there |
| PH-10 | The question and the confirmation of a pending release also serve the release of a hold that was replaced. The payment does not move | That hold is no longer the payment's |
| PH-11 | A report about a new hold that names only the hold, not our request, also counts when it came since the look: cancelled, failed or for another amount refuses "made", and a report that the hold stands refuses "no hold". One that agrees is in nobody's way | The provider's report cannot say that it is about a new hold. Without this, a hold that was cancelled after the look would have been recorded as good, and the earlier, good one freed |

**What still waits.** What follows when the provider goes on saying "pending" for good: the owner's question (with G-COM-002-16). The sandbox run (Z-63). **What Fixora cannot end by itself:** a hold that somebody completed at the provider by hand after "no hold" was confirmed. It opens an item, and staff cancel it on the provider's own page (PH-9). A hold whose answer was **lost** and that the provider then shows as cancelled is ended by two people: NT-14 (G-COM-005-46). Another hold was named for the same request: see the next section (G-COM-005-48).

Tests: `pending-hold.integration.test.ts`, `calls.integration.test.ts`, `adapter.test.ts` ("the key of a hold never leaves the adapter"), `verifier.test.ts`, `sources.test.ts`, `read-offer.test.ts`, `ask-words.test.ts`, `reads.test.tsx`.

## Two holds named for one request that was answered with "pending" (2026-12-30, G-COM-005-48, its own pull request)

**Tier HIGH, test money only.** Recommended option under the part-owner's standing instruction. It opens two steps that already exist for one more case: the look at the homeowner's whole list (G-COM-005-15) and the step for several holds (ADR-0023 RH-16). No migration, route, event, state or permission.

| # | Decision | Why |
| --- | --- | --- |
| TH-1 | It serves an open request for a first hold, or for a new one in place of an earlier one, that the provider answered with "pending" and for which two or more holds were named, by its answer or by a report about our request | Before this, nobody could ask about either hold, and the homeowner stayed blocked |
| TH-2 | **A first hold:** one person looks at every hold of the homeowner, and another one confirms that nothing was taken, never before 23 hours after the request. Every named hold must be in the list and gone, and none in it may name nobody | The same step serves a first hold whose request is closed, so what a new card needs stays the same (`every-hold.ts`) |
| TH-3 | **A new hold in place of an earlier one,** and a first hold once something said that one of its holds was charged: each hold is asked about by its own reference, one at a time, and **two people settle each**. A look counts only while it is newer than every report about any of these holds | One that is gone says nothing about the other (RH-16) |
| TH-4 | A hold that stands settles nothing, also with exactly the amount asked for. Staff cancel it on the provider's own page, and then it is seen as gone | Nobody can say which of two is the one Fixora asked for, and recording one would leave the other without an owner |
| TH-5 | One that was charged is recorded by two people, as every other charge that Fixora did not ask for | RH-16 |
| TH-6 | The request ends once every hold is settled: a first payment ends and a new card can be entered; with an earlier hold, that one stays. A report after that stops a new card or a new hold until a person has looked | The rules after the end did not change |
| TH-7 | A first hold with one named hold, while a hold is also reported that names no request of Fixora, uses the look at every hold too. If that other hold is in the homeowner's list, it stops the end (EH-3); if not, it is of somebody else | One person's confirmation was refused already (EH-8), and nothing else was offered. The same dead end, by the same condition |

**When the look at every hold is offered for an open request answered with "pending"** (`needsEveryHold`): it is a first hold, its payment still waits for it, its number carried no other request, and nothing asks for a look at one hold by itself (TH-3); **and** two or more holds are named for it, or a hold was reported since the request that names no request of Fixora (TH-7). **It is not offered** for one named hold without such a report: that hold is asked about by its reference, and one person confirms (PH-1 to PH-11). It is not offered either for a new hold in place of an earlier one, or for an open request with any other answer. For a closed request and for a lost answer nothing changed.

A report of a hold that names no request, arriving after such a request ended, opens no item on this payment. That is the existing rule for every request ended this way.

Tests: `pending-hold.integration.test.ts`, the two groups named G-COM-005-48. **Broken by hand, one at a time, and restored: seven.** Tests caught six: the list is not offered for "pending"; the list is offered with one hold only; a report that names no request does not count; a new hold is not served; a report since the look is ignored; a look that nobody confirmed settles a hold. The seventh was not caught by a test. That limit is older than this change and is in the register (G-COM-005-51); the next section closes it.

## A lost answer that is found while more than one hold is named (2026-12-30, G-COM-005-51, its own pull request)

**Tier HIGH, test money only.** Recommended option under the part-owner's standing instruction. No migration, route, event, state or permission. The two ways for two people are the existing ones, and who confirmed is kept where they keep it.

| # | Decision | Why |
| --- | --- | --- |
| FA-1 | An open request for a hold is not settled while its answer is lost, "pending", or was found later, by a look or in a report. Only an answer of the call's own settles it | What was found is about one hold |
| FA-2 | With two or more holds named, two people settle it: a first hold by the look at every hold of the homeowner; a new hold, or a first hold of which a charge was said, hold by hold (TH-2, TH-3) | What became of one hold says nothing about another |
| FA-3 | The ordinary confirmation is refused (`REPORT_DISAGREES`) exactly while one of these ways serves the request. It is judged under the locks | A report can come between the look and the confirmation. Nobody is refused without a way out |
| FA-4 | The staff page says that nobody knows the outcome, and offers the looks. A person's look goes on to the holds | The page offers nothing that the server refuses |
| FA-5 | An answer of the call's own that was saved and not yet applied is still applied when another hold is named. Only its item stays open, for two people to look at the other hold (FA-8) | It is this request's own answer. The other hold is told of nowhere else |
| FA-6 | When a charge or a hold is recorded and its item is closed, a person keeps an item about another hold of the payment that is said to be charged | The closed item may have told of that one too. The confirmation of a read did this already |
| FA-7 | A report without an amount names a hold too. Whatever is not a decline counts, wherever Fixora asks which objects were named: for a hold, a charge and a refund. About the same object it says nothing new | The provider sends no amount when it cannot say how much is held |
| FA-8 | While anything but a decline names another hold than the one its call is recorded with, the open item of a request for a hold stops a new card or a new hold, also when the request itself was declined; and one person cannot close it. Two people do, and then a card is taken at once. An ordinary decline stops nothing | That item is all that tells of the other hold |
| FA-9 | Once two people settled each hold by itself, a new card is taken at once | Each hold was seen gone |
| FA-10 | (2026-12-31) FA-8 holds for every request that is decided, also for one that the provider refused | One person could close the only alert about the other hold when that alert had been opened for another reason |
| FA-11 | (2026-12-31) While a first hold can only be ended by the look at every hold of the homeowner (`needsEveryHold`), its last open item cannot be closed, neither by one person nor by two outside Fixora (`REQUEST_STUCK`). The look ends the payment and the item together, by two people, and another card is taken. A new hold in place of an earlier one needs none of this: its payment waits for nothing, and two people close its item | The payment waited with no open item, so nobody was reminded. No time limit is added, and nothing is sent by itself |

With one named hold one person confirms what was found, as before. The same when a hold was also reported that names no request of Fixora: the regular check gives that report an item of its own. A release that was found done while its hold was said to be charged went to two people already; a test shows it. Requests that ended before this change are not looked for: only test data can be among them.

Tests: `found-answer.integration.test.ts`, in every order in which the answer is found. **Broken by hand, one at a time, and restored: eight,** all caught. One of them is the seventh rule of the section before. For FA-7 to FA-9 (review of #1337): ten more, all caught, also by `closed-charge`, `closed-refund` and `hold-in-doubt.integration.test.ts`. For FA-10 and FA-11 (group "G-COM-005-51: the provider refuses the request, and another hold was reported for it"): each taken out once, both caught.

## A new hold that was declined and is reported as made (2026-12-30, G-COM-005-59, its own pull request)

**Tier HIGH, test money only.** Recommended option under the part-owner's standing instruction. No migration, route, event, state or permission.

| # | Decision | Why |
| --- | --- | --- |
| DM-1 | A report that a hold was made gets an item of its own (`PROVIDER_ANSWER_CONFLICT`) once the call itself answered that it took nothing, also while the request's item is open. The answer counts, not the kind of that item | An item keeps the kind it was opened with. It says something else, and it stops neither another card nor the charge |
| DM-2 | One such item, however often the report comes, and whether the first item is open, closed or being closed | One alert that is true, not several |
| DM-3 | Its end is the existing one: two people state and confirm what was found at the provider (`FIX-COM-005-alerts-plan.md`). Then another card can be held | No new command |
| DM-4 | Another hold than the answered one, reported under the number of a decided request, opens the same item on its payment at once (G-COM-005-60), for a first and for a new hold, declined or made | It joined no call, so an item without a payment came days later. Meanwhile another card was held, or the charge went out |
| DM-5 | While such an alert is open, the earlier hold of a cancelled job is not freed by the regular check either; it is freed after two people closed the alert | Which hold is meant is what they find out |

**Not changed:** when the first card was declined, the homeowner's other card is held already, and only then the first hold is reported as made, staff get the alert, no further hold is asked for, and the charge of the other card's hold is not stopped (`second-request.integration` "the card is held twice after a person allowed it"). That charge is asked for once and is the right one; the first hold is what staff cancel.

The same goes for a report that comes after staff pressed charge and before the charge is sent: staff get the alert, and that charge still goes out. It is asked for once, for the approved price on the hold that counts. "Nothing more is charged until two people settled it" is about every charge that is asked for after the report.

For a first hold the charge asks only whether two answers about it disagree (`isHoldAnswerInConflict`), and does not read the calls' own table. A send writes to that table, and pressing charge does not wait for it: `payment-after-completion.integration`, group G-COM-002-22, holds this.

One person never closes the item of a request that made a hold while another hold is named for it, whatever the item was opened for (the rest of G-COM-005-51).

A first hold, a raise and a refund had the same rule already; `second-request.integration` now shows it for a report that comes before the next request, too. A charge: FIX-COM-005 R-12. A payout, by reading: a report that contradicts an ended request gets its own item, and one that a person already has cannot be sent again meanwhile.

Tests: `replacement-hold.integration`, the group named G-COM-005-59. **Broken by hand, one at a time, and restored: four,** all caught: the item that says "declined" does not count; the report joins that item; a second report opens a second alert; a repeated decline counts as news.

After the review, for DM-4 and what one person can close (`found-answer.integration`, `ended-charge.integration`), one at a time again: a call that took nothing does not count; the same for one that was refused without a try; the other hold is not told of; the item keeps the rule of the kind it was opened with; the charge does not look at the first hold; an open contradiction does not count. All caught. **Caught by no test: two,** that the item is the one its request is linked to, and that the request was applied. The first can only ask for two people more often. **The second was wrong, and is corrected 2026-12-31** (FA-10).

# Box 4: a hold or a charge about which the provider's words do not fit together (G-COM-005-29; 2026-12-29)

Tier HIGH, test money only. **Recommended option taken under the part-owner's standing instruction; looked at again before live keys.** The rules are in `docs/04-domains/07-commerce.md`, amendment of that day. No migration, state, event, permission or route is new.

**The cases.** The provider's answer and its report about a first hold disagree. Or, through a defect, the number of a hold or a charge had already carried another request, so this one was never sent.

| # | Decision | Why |
| --- | --- | --- |
| HD-1 | The hold itself is read, by its reference, when everything that was ever said about the request names exactly one hold | The hold's own record is newer than both words. With two holds, one that is gone says nothing about the other |
| HD-2 | For a **hold** in doubt: one person reads, and always another one confirms exactly that read. For a **charge** whose number was used: two people for every charge that is shown, for an end after something had said that it was charged, and for "not charged" (`CONFIRM_NOT_TAKEN`). The saved answer of the other request counts as such a word when it succeeded and names this payment's own hold, or none. When its hold is gone and nothing ever spoke of a charge, one person confirms, as for every other charge | Which word is right is a judgement. A hold that is simply gone is none |
| HD-3 | Only a hold shown as cancelled and never charged ends the payment. Standing, not found or no answer: nothing to confirm | The homeowner must not have two holds |
| HD-4 | A hold that a disagreement was about, shown as charged, is recorded by two people as every reported charge | It is this payment's own hold |
| HD-5 | A charged hold of the **other** request under the number is never recorded here (`NOT_CONFIRMABLE`) | Nobody knows whose card it was |
| HD-6 | Nothing names a hold: the rules NT-1 to NT-10 apply, and the read also searches all of this company's own account at the provider for the number (not other accounts). A hold found there, or a search without an answer, is no proof | The other request may have been for another homeowner, whose list Fixora would not see |
| HD-7 | A charge whose number was used is judged by the payment's own hold. Gone: the payment ends. Charged, **with whatever amount, also exactly the one asked, and whatever fee is named**: two people record what was charged, without a fee. Standing: it can be tried again only when the other request's answer was lost, or that request was declined or not taken | Fixora knows the hold and whose it is. This request was never sent, so its fee was never taken |
| HD-8 | Fixora never cancels the hold itself | It may belong to somebody else |
| HD-9 | When a charge whose number was used is settled, its item stays **open** unless the other request took nothing by its one answer, or charged this payment's own hold and that charge is recorded. The decided charge of a kept hold and a report that two people set aside leave it open too. It does not stop a new try or a new card, and a person closes it by hand after looking at the other request | That request may have charged another homeowner's hold, and nothing else would tell of it. The safe option |
| HD-10 | Where the server would always refuse, whatever a new read shows, staff are offered nothing (all of `reported_charge` is null) and the page sends them to the commerce lead. When a charge of the hold was disputed and the read shows none, that read cannot be confirmed, but the provider can be asked again: only `operation_id` is set | A button that never works hides that somebody must decide. The hold may have been charged after the read, and a new read then shows it |

**Without a command, by case.** Each keeps its last item (`REQUEST_STUCK`), and no new card is taken:

- (two different holds, and a conflict that names no hold: built later the same day, the next part;)
- the number was used for a request of another kind;
- the named hold is a valid one of another homeowner. It must not be cancelled, so it never reads as gone. What is owed here needs the engineering lead;
- the other request's hold was charged (HD-5): who gets the money back is a rule for the owner;
- a hold that only the search finds and no report names;
- a charge whose number had carried a charge that succeeded on another hold, unless this payment's own hold is gone;
- a charge whose number had carried a request for a hold, while this payment's own hold still stands, or was charged after that request had made another hold.

These stay blocking before live keys (register G-COM-005-29).

Tests: HD = `hold-in-doubt.integration.test.ts`; the page in `read-offer.test.ts`, `not-taken.test.ts` and `kept-hold.test.tsx`.

# Box 4: every hold of a request is gone (G-COM-005-15; 2026-12-29)

Tier HIGH, test money only. **Recommended option taken under the part-owner's standing instruction; looked at again before live keys.** The rules are in `docs/04-domains/07-commerce.md`, amendment of that day. One table is new (`commerce.not_taken_read_holds`); no state, event, permission or route is. The staff view has one new field.

**The cases.** Two different holds were named for one request. Or one was told of without its name. Or beside the one known hold another one was reported that names nothing that Fixora knows.

| # | Decision | Why |
| --- | --- | --- |
| EH-1 | The homeowner's whole list of holds since the request is read, not one hold | One hold that is gone says nothing about another |
| EH-2 | The list must show at least one hold of the request, and every hold that was named | Something told of a hold. A list without it is of another customer, or not whole |
| EH-3 | An entry that names no request of Fixora stops it, also when it is gone | Nobody can say what it was for. The safe option; its way out stays open |
| EH-4 | Only "cancelled, and nothing received" is gone. Every other status, also an unknown one, still stands | The homeowner must not have two holds, or pay twice |
| EH-5 | The rules NT-4 to NT-7 apply: 23 hours, a newer read replaces an older one, two people, the payment's lock | The request may still arrive until then |
| EH-6 | What was told of before the read does not refuse it; what came since does | The doubt is what the question answers. Newer news is not in the list |
| EH-7 | A request whose number had carried another one is never served | That one may have been for another homeowner, whose list this is not |
| EH-8 | One person's end of a wrong hold is refused while a stray hold is reported; two people then decide on the list | The payment could end beside a hold that still stands |
| EH-9 | The existing tables and command (`CONFIRM_NOT_TAKEN`, `hold_gone`) are used | The two people and the append-only record are held by the database there already |
| EH-10 | News after the end opens an item, and closing that one lets a new card through. The item that the confirmation closed does not count | The confirmation looked at older news. Without an item the homeowner would be stuck and nobody told |
| EH-11 | After the end a hold that was not seen gone stands in the way by its name, not by the time of its report. The same for the confirmation: every named hold must have been in the list | A report's time is the start of its transaction, which can be before the read. A late report of a hold that was seen gone gets an item as before, and closing it is enough |
| EH-12 | The references of the request's holds in the list are kept with the read, gone or not | A charge or a dispute may name a hold that nothing else named |
| EH-13 | A lost answer and a reported hold that names nothing: "it never arrived" also needs the homeowner's list, with holds of other requests of Fixora only | The hold may be this request's. Somebody else's must not stop the homeowner for good |
| EH-14 | None of this ends a request for a new hold in place of an earlier one; EH-13 applies to it | The hold that counts stays, so no payment ends |
| EH-15 | Closing an item is refused (`VERSION_CONFLICT`) when a report about a hold came after that closing began. The regular check's own item counts too when it is closed | The person has not seen that report. Otherwise no item would be open, every new card would be refused, and staff would have no way out |

**Known limits.** A report that names no request, or tells of a hold without its name, is found by its time only. When its transaction began before the read and is saved after it, the confirmation does not see it. A reported hold that names nothing, told of after the payment ended, does not stop the next card: it can be anybody's, and staff have the item for it. A second hold of a request whose first one was recorded (`APPLIED`), told of after the payment ended, gets only an unmatched item from the regular check; that was so before. All three are in the register. A report that joins an item which is already open, also one about a payout or about no known payment, raises the item's version, once for each report: a person who loaded the page before it cannot close the item (`VERSION_CONFLICT`) and looks again.

**Without a command:** a hold in this homeowner's own list that names no request of Fixora (EH-3); a list that could not be read to its end; and a list that does not show every named hold (EH-2). The last item stays, and no new card is taken. It blocks live keys (register G-COM-005-15), as does the rest of the sandbox proof. The provider's test mode has shown the list with a cancelled hold and one that stands (2026-12-29, `docs/implementation/FIX-COM-006-plan.md`, fourth run); a list of more than one page and a hold that ended by itself were not shown.

**A raise to another amount than asked** has a way on already: the earlier hold stays the recorded one, a person closes the item after a look, and the raise can be asked for again.

Tests: `every-hold.integration.test.ts`; `not-taken.test.ts` (Commerce and Operations); `hold-raise.integration.test.ts` "raised to %s"; the list in the adapter's own tests and the port suite; the page in `never-arrived.spec.ts`.

# Box 4: a refund that was paid while a dispute was being reported (G-COM-002-26, 2026-12-30)

Tier HIGH, test money only. **Recommended option taken under the part-owner's standing instruction; looked at again before live keys.** The rules are in `docs/04-domains/07-commerce.md`, amendment of that day. No migration, state, arrow, event, route or permission is new.

**The case.** Staff ask for a refund of $50 and it is sent. In that moment the bank reports a dispute of the same charge, so the payment reads `DISPUTED`. The provider then answers that the $50 were paid. Fixora refused to record it, for good: the customer had the money, and the record said "asked for".

| # | Rule | Held by | Proven in |
| --- | --- | --- | --- |
| RD-1 | The provider's answer alone still records no refund beside a dispute; a person gets the item | `completeRefund` | DF "sent again and paid while a dispute is being recorded"; the unit test of G-COM-002-26 |
| RD-2 | One person asks the provider, another one confirms that read, also when it shows exactly what was asked. The provider's whole list of refunds is needed | `refundShownPaid` | RF "one person asks the provider and another one records it", "the provider's list was not read to its end" |
| RD-3 | The payment stays `DISPUTED`. No new refund becomes possible | `completeRefund`; the states of `prepareRefund` | the same |
| RD-4 | Never more than was charged. The whole charge as one refund stays impossible, as on a `CAPTURED` payment (OD-COM-003-01), and is not offered | `isWholeRefundOfCaptured` | RF "the provider paid the whole charge for it"; the unit test |
| RD-5 | The payout stays refused (`REFUND_RECORDED`), also when the homeowner lost the dispute | The rules of a payout, unchanged | DF "a refund that was paid while the dispute was being reported" |
| RD-6 | When that refund fails later, two people take the record back (G-COM-005-37), and the payment stays `DISPUTED` | `takeBackRefund` | RF "it fails afterwards" |

A charge that two people took into the record keeps its own rule (G-COM-005-16): there one person is enough.

**What this does not settle.** The bank may give the same money back a second time; who bears that is not decided (G-COM-005-6). The whole charge refunded in one step beside a dispute stays with a person.

RF = `refund-failed.integration.test.ts`, DF = `dispute-facts.integration.test.ts`.

# A raise that the card provider refused outright (G-HO-013-H5-1, 2026-12-30)

Tier HIGH, test money only. **The defect:** when the provider refused to raise a hold at all, instead of declining it, the homeowner was offered the same raise of the same card again, and could press it without end. A test showed that first.

| # | Rule | Held by | Proven in `replacement-hold.integration`, "where the account can raise a hold" |
| --- | --- | --- | --- |
| RC-1 | A raise that the provider refused counts like a declined one: the next request is a new hold, never the same raise again | `isAnsweredNo` | "the provider refuses the raise itself ..." |
| RC-2 | The payer's status names which cards were declined for this total: the card of the earlier hold, the one entered since, or both (`method_not_accepted`). Only a decline says that. A request that the provider refused for another reason, for example a wrong access or a card that could not be read, says nothing about the card | `isCardDeclined`, `askedOffer` | "declined: the page is told which card ...", "only the entered card was declined ..." and the one above |
| RC-3 | The page says plainly that this card did not accept it. It offers another card or support, and the earlier card only while that one was not declined. When nothing is known about the card, the words stay as they were and the earlier card stays on offer | The homeowner's page | `status.test.ts`; `ho-013-payment-states.spec.ts` |
| RC-4 | A raise that never arrived says nothing about the card: it is raised again | `isAnsweredNo` | "a raise that never arrived says nothing about the card ..." |

**Both parts of 2026-12-30 broken by hand, one at a time, each caught and restored (9).** Beside a dispute: two people cannot record it; the provider's answer alone records it; one person is enough; the whole charge in one step is recorded; a refund that failed later cannot be taken back. The raise: one that never arrived counts as refused; the two cards change places; a refused raise is offered again; the first request counts and not the last (caught only after a step was added to the test).

# Pay that waits only for an owner's rule is told of (box 4, 2026-12-30)

Tier HIGH, test money only. No migration. **Before:** a company's pay could wait for good because a rule is missing, and no open item said so. The box asks that such an alert stays in sight. This part adds the alert. It does not make the rule, so the three rows of "Nobody can know, or a person must first agree a rule" stay open.

| # | Rule | Held by | Proven in |
| --- | --- | --- | --- |
| PW-1 | A charge that two people recorded: one item as long as the company's list says that its pay waits. For a job that ended, until the homeowner has all of it back: neither the staff page nor any list says that this charge needs somebody | `isRecordedPayWaiting` | EC "another amount was charged than agreed ...", "a charge beside another payment ...", "two earlier payments of one job ..." |
| PW-2 | A lost dispute, once no item about a dispute is open. A won one tells nobody | `disputeReturnOf` | DF "the bank decided for the homeowner ...", "the bank decided for Fixora ..." |
| PW-9 | A dispute that refuses the payout and was neither won nor lost for certain, once its items are closed: an inquiry that ended without a decision (the provider's `warning_closed`), reports that do not agree, or one that is still open. The refusal is meant to last: only a win lets the payout go (`disputeStands`), and it is not loosened | `isDisputeUnsettled` | DF "an inquiry of the bank ended without a decision ...", "the items are closed and the dispute ..." |
| PW-3 | A refund that was paid, a part or all of it, or one whose money two people recorded as given back another way (G-COM-005-40). One that was only asked for, declined, or reported as failed since is none | `undecidedPayOf` | DF "a refund was paid before the company was ...", "a refund that was only asked for ...", "the only refund is reported as failed ...", "money of a declined refund that was given back another way ..." |
| PW-10 | A charge for unfinished work that two people decided, while no completion is on record: told from the start, before any refund or dispute, because its payout is refused for good (`WORK_COMPLETION_UNKNOWN`). A completion that comes after all takes the cause away. `CHARGED_JOB_ENDED` (G-COM-002-27) asks for a charge that nobody decided, so one payment never has both. A decided charge that was first said to have taken nothing is stored as not charged beside a newer proposal, and is still their decision | `isUnfinishedWorkCharged` | KH "the company is not paid for unfinished work until an owner makes a rule" (six) |
| PW-11 | A completion that comes late while `CHARGED_JOB_ENDED` is open: that item tells already, also when a refund or a dispute follows. Once a person closed it, the next run opens the item of this list. In the other order no `CHARGED_JOB_ENDED` is opened | `TOLD_BY` | KH "the completion of a charged job comes late" (two) |
| PW-4 | PW-2, PW-3 and PW-9 only when the work is owed: the completion is on record, or two people charged the work of an unfinished job. Without either, the charge of a job that ended is another item (G-COM-002-27) | `undecidedPayOf` | DF "nobody said that the work is completed ..." |
| PW-5 | One item for each payment, also with two workers. The unfinished job goes before a dispute, and a dispute before the refund; the next one follows once the first item is closed | `tell` | DF "both hold ...", "two workers look at the same moment ..." |
| PW-6 | A payout that a dispute check holds back keeps its own item and gets no second one. The other way round, an item of these kinds does not keep a later check from opening its own | `heldPayouts`, `tellOfHeldPayouts` | DF "a dispute check holds the payout back ...", "the refund was told first, and a later check ..." |
| PW-12 | It says nothing about any request: a look at an earlier hold that needs a second person opens an item of its own beside it (as `CHARGED_JOB_ENDED`, G-COM-002-27) | `advance.ts`, `isUndecidedPayItem` | `replacement-hold.integration` "an item about pay that waits for a rule says nothing of the earlier hold either ..." |
| PW-7 | The item cannot be closed while its cause holds, and Fixora never closes it. It stops no refund | `isSignOfUndecidedPay`, `readRefundStanding` | DF and EC, the same tests |
| PW-8 | The database picks the payments that can have a cause and have no such item, 100 at a time to the end, so pay that waits only for its review period costs nothing. One that fails keeps no other from being told, and makes the run `partial` | `createTellOfUndecidedPay` | DF "a run that is stopped goes on from there ..."; the worker's "pay that waits for a rule ..." |

**Broken by hand, one at a time, each caught and restored (23).** The item can be closed; the completion is not asked for; a declined refund is not sent again beside the item; a held payout gets a second item; the charge of an ended job does not count; an unsettled dispute is not told; it is told while its own item is open; another charged payment is ignored; a charge that was given back whole still counts; a second item beside the first; a won dispute counts; a refund that was only asked for counts; one that was reported as failed since counts; money given back another way is ignored; the database does not look for such records. After the review of 2026-12-30: a record that waits for its second person counts (caught by no test before; a won dispute makes the database read the payment, so a test now holds it); an item of these kinds hides what a later check found; the database does not look for a decided charge; the unfinished job is told last; any unfinished job counts; a proposal of one person is enough (caught only after a test was added); the completion is ignored; the item of an unfinished job can be closed.

**Held pay that opens no item.** Each waits for something other than a missing rule for this one payment, or the case is shown elsewhere. There is no list of waiting payouts for staff, so "staff" below means somebody who opens that page.

| Why the payout waits | The company sees | Staff see |
| --- | --- | --- |
| No approved payout rule is in force (`RELEASE_RULE_UNCONFIGURED`). It holds every payout alike, not one | The payout with its amount, "Not ready for payout yet"; not why | The reason, on the payout's page after "Check whether this payout can be sent". An item for each payout would only repeat one missing setting |
| The rule asks for the customer's sign-off, and there is none (`SIGNOFF_MISSING`) | The same; not why | The reason, in the same place. The customer can still sign off, so nothing is stuck for good. The recommended rule asks for none |

**Two more cases have an item since the lead's answer of 2026-12-30 (`PAY_WAITS_REFUND_UNCLEAR`):** a refund whose outcome is unclear, and one that was tried more than once, both with their own items closed. No owner's rule is missing there, but the pay waited and no alert was left. The payout's own rule decides (`refundsThatMayTakeMoney`): while such a refund counts and no open item tells of it, one item stands. Once the refund is shown as not paid the pay goes on, and the item can be closed; once it is recorded as paid, `PAY_WAITS_REFUND_PAID` follows. The database's first pick does not find a refund by hand that was taken out of the record and is then called paid once more: nothing is lost by it, because the alert about those two answers always stays open.

**Deployment.** The worker that knows the six kinds must run before anything publishes them.

**For the lead:** the staff words of the six items and of one refusal (`PAY_UNDECIDED`) wait for approval. **Question for an owner, with counsel (G-COM-005-6):** the bank's inquiry ended without a decision and no money was taken. May the company then be paid as after a win? Until that is answered the payout stays refused. **One case left:** two people recorded a charge for unfinished work that others had decided before, only its fee is not known, and all of it was given back. Its item can then be closed, although a refund's part in the company's pay is not decided (OD-W6-06).

EC = `ended-charge.integration.test.ts`, DF = `dispute-facts.integration.test.ts`, KH = `kept-holds.integration.test.ts`.

# Box 4: a refund that Fixora never asked for (2026-12-29, its own pull request)

Tier HIGH, test money only. **Recommended option taken under the part-owner's standing instruction; looked at again before live keys.** The rules are in `docs/04-domains/07-commerce.md`, last amendment. Two new tables, no new state, event, permission or route.

**The rule in one line.** The provider's whole list shows it to one person, and another person records exactly that one.

| # | Rule | Why | Proven in `refund-checks.integration`, "FR" |
| --- | --- | --- | --- |
| FR-1 | Kept is what the whole list shows as paid and what no request of Fixora is known for | A request of Fixora has rules of its own; two ways to record one refund would count it twice | "pending ones, and ones that a request of Fixora names, are never offered" |
| FR-2 | Another person than the one who asked for the list confirms it. Never the payer or a member of the paid company | One person alone cannot make money read as given back | "one person looks, another records it ..."; "never the payer or a member of the company, and never twice at once"; "the database holds that they are two people ..." |
| FR-3 | The newest whole list counts. A list that was not whole replaces nothing | It proves nothing | "a newer look replaces what an earlier one found ..." |
| FR-4 | A report since the look that it failed refuses the confirmation | Two words that differ | "a report since the look says that it failed: refused" |
| FR-5 | While a refund that Fixora asked for is undecided, nothing is recorded | It may be that very refund | "a refund that Fixora asked for is undecided ..." |
| FR-6 | Refunds together never exceed the charge, and the whole charge is not given back in one step | The limit of every refund; OD-COM-003-01 | "more than the charge, or the whole charge in one step ..."; "two of them, one after the other ..." |
| FR-7 | A disputed payment is refused | What a refund beside a dispute means is a part of its own | "a dispute of the payment is recorded ..." |
| FR-8 | It is a paid refund from then on, and recording it is no look at the list | The next refund rests on a list that agrees | "one person looks, another records it ..." |
| FR-9 | When a refund of no known request is reported, the list can be asked for from the charge | Otherwise a payment without a refund of its own had nothing to press | "Fixora never asked for a refund ..." |
| FR-10 | One that is reported as failed after it was recorded, or that a later whole list does not show as paid with its amount, is in question until the whole list, asked for after that, agrees again: the payer reads that it is being checked, nobody counts on that money, no further refund goes out, and it has an item of its own that cannot be closed before (from 2026-12-30: one about another refund or a hold does not count for it, and what closes it with another doubt opens a new one) | Fixora has no request of it to ask about, so only the list can answer. Before, it went on counting as given back once every item was closed | "one that fails after the list agreed and every item was closed ..."; "it failed: it is not money that the customer certainly has back"; "no report, but the list ..." (failed, missing, another amount, a report before it was found); "the whole charge was given back, and the list shows one of them as failed ..."; "another refund made by hand is found later ..."; "the alert is not under an unknown payment ..."; "both are in doubt ..." (both orders); "two of them fail ..."; "a command that settles another doubt ..."; "the look at another request shows it as failed ..." |
| FR-11 | One refund of the provider is recorded once, on one payment | Two payments could otherwise both count the same money | "the same refund of the provider is recorded on one payment only" |
| FR-12 | When the newest look at the whole list shows a recorded one as failed, another person than whoever looked and whoever recorded it takes the record back (`TAKE_BACK_FOUND_REFUND`, G-COM-005-42). Missing from the list, pending, or listed with another amount is no proof. Refused after any newer look, and when a report since says anything but that it failed | One person would otherwise judge their own look or their own record. G-COM-005-37 bars only whoever looked, because there Fixora itself had asked for the refund and nobody had recorded it by hand | "another person takes it back ..."; "one that ... proves nothing"; "only the newest look counts ..."; "a report since the look says that it was paid ..."; "never the payer ..."; "the database holds who may confirm ..." |
| FR-13 | It is then `FAILED` for good: no request could pay it, it counts against no limit, and the payer does not see it. Exactly what it covered is owed again, once, with an item; what was asked for while it counted was asked for beside that. One that a person had closed as not owed before stays closed | The homeowner does not have that money, and a new refund must be possible | "another person takes it back ..."; "two confirmations, reports and the regular check at once ..."; "exactly what it covered is owed again ..."; "a refund that a person had closed ..."; "the whole charge had been given back ..."; "G-COM-005-42: one that was taken out ..." in `refund-cover.test.ts` |
| FR-14 | While the list shows a recorded one as failed, no other one is recorded: that record is taken back first. And whichever is settled first, what is left of a refund made by hand covers what is owed again, also when the one that failed was asked for by Fixora. It never leaves the one that it was recorded for, and does not cover one that was asked for only after it | The second one may have been made in place of the one that failed. In the other order it covered nothing, and the same money could be sent again | "the second one is recorded first: refused ..."; "a second one was made by hand in its place, and it is taken back first ..."; "both were recorded before the first one failed ..."; "another one was made by hand in its place ..." in `refund-failed.integration`; "one made by hand covers ... fails later ..." there; "one that failed and another one made by hand ..." in `refund-cover.test.ts` |
| FR-15 | Recording one closes the items that say only that a refund is owed which it covers whole | Nothing is owed there any more | "a second one was made by hand in its place ..." |
| FR-16 | One that was taken back takes no money: it holds no payout and stands in no refund's way, until a report or the list calls it paid, or on its way, once more. Then it counts again for both, a person is told, and the item stays until a later whole list shows it otherwise | It has no request to ask about, so only the provider's word on it counts | "after it is taken back ... goes out, once, and is paid"; "it holds no payout any more ..."; "a report alone calls it paid once more ..."; "called paid once more before the new refund is sent ..."; "it is shown as paid again after that ..."; "G-COM-005-42: made by hand ..." in `payouts.integration` |
| FR-17 | Whoever recorded one, took its record back, or closed an alert about two answers on a payment that has one, does not send the payout of that payment again | Each of these can let the payout go. The alert can stand under the request of the charge, because Fixora has no request for such a refund | "G-COM-005-23: a refund of the payment that two people settled" in `payouts.integration`, the three cases "... without a request" and "closed as an alert under the request of the charge" |

**Who reads failed or recorded refunds, and one that was taken back (every caller, looked at on 2026-12-30).** `failed for good` means `FAILED` with `isTakenOut`, and no request.

| Reader | What it does with one that was taken back |
| --- | --- |
| `refundsFitTheCharge` (the claim) | **Was wrong:** looked for its request and stopped with an error, so no later refund was ever sent. Now left out, unless it is called paid once more |
| `refundsThatMayTakeMoney` (payouts) | **Was wrong:** counted it for good. Now as above |
| `amountsStillOwed` (`refund-cover.ts`) | **Was wrong** for a second one made by hand before that (FR-14). Gives nothing, is never owed |
| `confirmFoundRefund` | **Was wrong:** did not look at it (FR-14, FR-15). The limit leaves it out |
| `tellOfFoundRefund`, the sweep, closing an item | **Was wrong** for "paid once more" (FR-16). "It failed" once more is no news |
| `retryDeclinedRefund`, `withdrawUnsentRefund` | **Was wrong** for every one that Fixora never asked for: ended in an error. Now refused (`REFUND_NOT_REQUESTED`) |
| `recordedForOthers`, `refundsSetAside` (what is said under another refund's name) | **Was wrong:** its name counted for the request again. Now it stays the name of that other one |
| `GetRefund` for the payer | **Was wrong:** read as waited for. Now closed. The payer's list leaves it out |
| `GetRefund` and the list for staff | Right: `taken_back`; now also `in_question` when it is called paid once more |
| `RefundPayment` and the refund rules (`refundTotal`), the payment's state after a refund or a take-back | Right: a failed one counts against no limit |
| `readRefundStanding`, `replacedRefundsStillFailed`, `failCountedRefundAgain` | Right: only refunds that replace one another; one without a request never does |
| `countFailedRefundAgain`, `earlierRequestInTheWay`, `refundNewsSinceAsked`, `refundsNotPaidOf`, `isRefundUndecided`, `uncheckedRefundInTheWay` | Right: they go by requests, and it has none. The report or the list that calls it paid stops the send in the last one |
| `refundsShown`, `foundNotShownPaid`, `foundRefundsEverFailed`, `foundRefundsSaidFailed`, `foundRefundsInQuestion`, `refundListToCheck`, `requestOfUnknownRefund` | Right: only those recorded as paid. In the list it is no longer expected; shown as paid, the list differs |
| `foundIn`, `isProviderRefundKnown` | Right: it is known by its name, so it is never offered or recorded a second time |
| `chargeDifference` (what is owed back of a recorded charge) | Right: only completed ones are given back |
| `certainlyBack`, `isGivenBack`, `refundsSaidFailed` | Right: only completed ones give money back |
| `closeRefundItem`, `takeOutRefund`, `closeOwedRefundItems` | Right: they go by requests |
| `confirmRefundFailed`, `refundToConfirm`, `isRecordSaidFailed`, `provider-record.ts`, `not-taken.ts`, `advance.ts` (completing, scope, a read of a recorded one) | Right: they look up the refund of one request |
| The events (`outbox-sink.ts`) | Right: only completed ones are summed; the take-back tells nobody that money moved |

**Fixora cannot know who made it.** The provider does not say, so whoever made the refund by hand is not refused. The page says so and asks that person to leave the confirmation to a colleague.

**Open, by area.**

- A refund that would take all refunds together above the charge, and one that gives back the whole charge in one step, stay blocked with their item. Both wait for the owner.
- **The same through money given back another way (G-COM-005-45, before live keys).** Once two people confirmed such money, it counts in that limit (RO-16). A found refund above what is left is then refused, whoever looks again: the customer's total reads too low, and further refunds and the company's payout stay held.
- A refund beside a dispute.
- **The way back after it was taken back.** The provider can refuse every later refund of that charge (seen in the test account on 2026-12-30, live not proven). What is owed again is then given back another way and recorded by two people (G-COM-005-40, RO-1 to RO-11), not asked for again.
- **One that was taken back and is shown as paid once more.** While the provider's list goes on showing it as paid, no further refund and no payout of the payment goes out, and no step ends that: a refund of the provider is recorded once. A person is told, the item cannot be closed, and staff have to go to the commerce lead. Nobody has seen the provider do that, and no sandbox run tried it; it fails closed.
- While a payment is disputed, such a record can be taken back (with #1243); the payment stays disputed, and what is owed again waits until the dispute ended.
- A refund at the provider that carries a request number unknown to Fixora reads like one made by hand: the list reader does not pass that number on.
- If no report comes and nobody asks for the list, nothing notices a refund made by hand.
- What the contractor's share is after it (OD-W6-06).

**Seen in the provider's sandbox on 2026-12-30 (UTC), once.** A script that is not committed made a test charge and refunded 9.00 of it directly at the provider, with nothing of Fixora's on that refund. The adapter's own list, empty before, then showed exactly that one: paid, with its amount, and under a name that the database can keep. Beside a refund made through the adapter the two were told apart. All 8 checks passed.

**What that run does not prove:** a list of several pages; a refund made by hand that is pending or fails later; and the whole path through the API and the staff page.

Tests: FR in `refund-checks.integration.test.ts`; in the browser `refunds.spec.ts`; `found-refunds.test.tsx`.

**FR-10 and FR-11 broken by hand after the review of #1225, each caught and restored (7).** The money still counts as back; any later look clears it, also one that shows it as failed (caught only after a step was added to the test); a report of a failure does not ask for a new look; the alert can be closed before; the same refund on two payments; a report of a failure tells nobody; the recorded refund is not told. **After the second review, each caught (6):** what only the list shows is ignored; a missing one is ignored; another amount counts as paid; every later look counts against it; a list that was not whole counts; the last alert can be closed.

**FR-12 and FR-13 broken by hand, one at a time, each caught and restored (14).** Whoever recorded it confirms; whoever looked confirms; missing from the list is proof; any earlier look counts; a report that it was paid is ignored; a member of the payer's side confirms; what it covered gets no item; the alert under the same request hides what is owed; a refund that a person had closed is opened again; a refund asked for in between counts against what it covered (the database test caught this only after its amount was changed); nothing is owed again; a late report opens an alert (one of two checks did nothing and was removed); the regular check calls a person for it; it stays in question.

**FR-14 to FR-16 broken by hand, one at a time, each caught and restored (20).** The claim looks for a request of a taken-back one; the claim never counts one that is called paid once more; the second one is recorded first; a look that was not whole lifts that refusal; what is left of a found one is lost; it is there twice (caught only after a step was added to the unit test); the second one failed too and gives nothing back; one made by hand counts as made beside; a payout is held for good; a payout goes out although it is called paid; a report that it was paid opens nothing; its item can be closed; the look does not keep that it was shown as paid; no later list clears that; the item that it is owed stays; it is sent again; it is withdrawn; the payer reads that it is waited for; its name counts for the other request again; and, joined with #1243, the take-back moves a disputed payment. A twenty-first changed nothing: a second check in the query of what is called paid once more did no work, and is gone. **After the second review, each caught (3):** one made by hand leaves the refund that it was recorded for and covers an earlier one that failed later; what is left of it covers nothing that failed later; one that the list shows as on its way counts as failed. **After the third (1):** what is left of one made by hand covers a refund that was asked for only later.

# What came first is counted, not timed (G-COM-005-39, 2026-12-30, its own pull request)

Tier HIGH, test money only. Recommended option taken under the part-owner's standing instruction. **The defect:** whether a report of the provider is newer than a check that people asked for was decided by two times of the database. A clock that is set back can turn that order around. **The rule now:** one counter of the database, `platform.event_order_seq`, numbers what is compared, and the numbers are compared. The times stay in the rows, for display and for time windows. No state, command, event, permission or amount changes.

| # | Rule | Held by | Proven in |
| --- | --- | --- | --- |
| EO-1 | A check takes its number before the provider is asked. A report, an answer, a confirmation, a request and an item take theirs when they are written, where the time was taken before | `startAsking`, `providerAskStart`; the column defaults of migrations `0194` and `0195` | RC, RF, RD, NT, EH, WH, RH, DF and PC, the tests named G-COM-005-39 |
| EO-2 | A counter orders the moment the number is taken, not the commit. Two transactions may commit the other way round. A report counts as answered by a check only if the check provably began after the report was stored; then the provider was asked after it had reported. In every other case, a tie included, the check is needed again | `beganAfter` and every comparison of two orders | RC "numbers and commits cross ...", "and the other way round ...", "a look that began at the very moment the other one was kept does not count" |
| EO-3 | No connection keeps numbers for itself (`CACHE 1`). A gap means nothing | Migration `0194` | RC "no session keeps numbers for itself ..." |
| EO-4 | A row without a number is older than every row that has one. This is so because a column is added first and gets its default after that, under the table's lock: no row that was there is numbered, and every later one is, also one that an instance of the version before writes. What the START of a check is numbered, EO-7 says. Among themselves, rows without a number keep the order of their times | `eventOrderSql`; both migrations | RC "a report without a number ..."; PC "reads from before the counter ..." |
| EO-5 | Where a closing must come after the news it closes, both must say so, the time and the number | `holdNewsAfterTheEnd`, `refundNewsSinceAsked` | RD "the clock is set back before the alert is closed ..."; EH, all |
| EO-6 | A refund that Fixora never asked for follows the same order: which look at the list is the newest, whether a report that it failed came after the look that found it, and whether the list was seen to agree after that report or look. So does which refund the newest "still pending" look named (G-COM-002-33) | `CLOSED_CALL_PENDING_REFERENCE_SQL`, `foundRefundsEverFailed`, `foundRefundsSaidFailed`, `listNews`, `isRefundReported`, `listFoundRefunds` | RC "the clock is set back between the steps ...", "the same for a report that it failed ..."; PC "after the clock was set back, the refund that the newest ..." |
| EO-7 | During a deploy an instance of the version before keeps checks too. It knows nothing of the number, so when its check BEGAN is not known, only when it was kept (`kept_no`, a default of the column). Such a check may end or contradict an earlier one, as if it were as new as it can be, and it proves nothing itself: what it found reads as "nothing", it clears no doubt, and nobody can confirm it. A report that disagrees with what it found about a payout still moves nothing, and it does not hide what an earlier look found (`standingPayoutFindings`). After such a report the next check already takes two people, whichever version kept the look (`reportDisagreesWithStanding`). One gap is accepted: such a look that shows a refund as failed leaves the refund recorded as paid as long as no report says so. No money goes out by that, and the next check shows it. The next check settles it. No rule that nobody may look during the switch is needed | `checkPlaceSql` and `isStartUnknownSql`, in every query for the newest or a later read or check | PC "a payout read by the version before the counter ...", "a read by the version before the counter ..."; PO "found failed, and then found paid by the version before ..."; NT, DF, RC and RF, the tests that name that version; PO "a look that the version before the counter kept during a deploy", all, with "the first fresh look already takes two people ..." |
| EO-8 | The checks of a payout whose reports contradict each other follow the same order: the newest one is not chosen by its time, in the code and in the guard of the database that lets a failed payout read as paid | `listReads`; `payouts_guard` | PO "a report after the confirmation opens the case again, both ways" |
| EO-9 | A closing of an item, and every change of a request, is numbered by a trigger, so also when an instance of the version before writes it. A person's closing counts as a check of a request that had ended only when it came after that end by the time and by the number | `number_item_closing`, `number_request_change`; `isCheckByPerson` | `earlier-requests.test.ts` "closed before the request ended, although the clock says after"; the schema test of the two triggers |
| EO-10 | A new comparison of such times, a new sorting by one, or a new `max` is refused, in Commerce and in the payment record (`platform/payments`): a source test holds the whole list of those that stay. It knows a time by the name of its column or field; one under another name it does not see | `sources.test.ts`, `TIMES_THAT_STAY` | The same, "the probe is real ..." |
| EO-11 | Taking the record of such a refund back (G-COM-005-42) follows it too: which look is the newest, whether a report came after the look that shows it as failed, whether a list was asked for after the refund was called paid once more, and whether what it covered had been closed as not owed before it was recorded (the record takes a number for that). A look whose beginning is not known takes nothing back and ends no alert. Of Fixora's fee beside a check (G-COM-005-41) the newest is shown by the same order | `listFailedFoundLooks`, `isFoundRefundShownFailed`, `listPaidOnceMore`, `takeOutRefund` with `closedSpansOf`, `latestPlatformFee`; `found_refund_records.recorded_no` | RC "the clock is set back between the steps: the record ...", "a look that the version before the counter makes during a deploy takes nothing back ..." |
| EO-12 | Several holds of one request (ADR-0023 RH-16) follow it too: which look about a hold is the newest, and whether anything was reported about any of them since. A look whose beginning is not known settles no hold | `listHoldReads`, `isAnyReportedSince`, `unsettledHoldsOf`, `isAnswerSetAside` | RH "the same after the clock was set back ...", "a look that the version before the counter makes during a deploy settles no hold" |
| EO-13 | A look at a hold that the provider had answered with "pending" (G-COM-005-44) follows it too: which look is the newest, which hold the last "still pending" one named, and whether a report came since, also one that names only the hold and not our request. A look whose beginning is not known ends "made", and nobody can confirm it | `isMadeHoldContradicted`, `holdReportedSince`, `isAnyReportedSince`, `keylessReportsOfNewHold`; `LATEST_CLOSED_CALL_READ_SQL`, `CLOSED_CALL_PENDING_REFERENCE_SQL` | PE "a new hold is seen as ..., the clock is set back ...", "a look that the version before the counter makes during a deploy ends the one before it ..."; RH "a report that names only the other hold says ... after the read" |

**After a restore.** The counter is part of the database, so a backup, also one brought back to a point in time, restores it together with the rows, and it is never behind them. What was written after that point is gone, reports and checks alike, and its numbers are given out again; no row that is left has one of them. A report that was lost this way does not count until the provider sends it again or a person asks the provider: the same as before this change. Whoever copies only the rows into another database must set the counter above the highest number first.

**Clocks that stay, by area.** A time still answers "how long ago", and for some comparisons it still answers "before or after":

- time windows: how long a request can still be answered, how long it may be repeated, how long the provider's lists may lag behind (five minutes), and how long the news of a completed job may take (three days, G-COM-002-27). After a clock was set back such a wait can last longer by that much; it does not end early because of it;
- disputes: a report beside a check, where the number of known reports is compared as well;
- what covers a refund that is owed, and which of a payment's requests an item is about. On which side of a refund made by hand an item was closed or opened is counted (`closedSpansOf`, RO-21); its other distances stay a time. After a clock was set back, the amount that reads as owed can be wrong, too high or too low; staff compare it with the provider. **Before live keys** (register G-COM-005-49);
- the requests of one payout, of one refund and of one payment among themselves: they are listed by when they were asked for (`asked_at`), and the last one is the one that counts now (`listReleaseIntents`, `listSilentReleases`). Each is asked for by a person under the lock of its payment or payout. **For a payout, before live keys** (register G-COM-005-39): when the clock is set back between two requests of one payout, the earlier request counts as the last one. The table of these requests has no number yet, so this needs a migration;
- lists and batches that are only worked off or shown oldest first;
- the newest of several records of one kind that people made one after the other: the amount two people confirmed for a refund, the request of a charge that was recorded, the refund an old request was for;
- whether a refund was recorded while the provider was being asked for its list (`refundsShown`, `foundNotShownPaid`). In doubt the list proves nothing, and it is asked for again;
- an answer from before answers were kept (`closedAfterAnswer`), and whether an item that is open about a released payout tells of it already;
- a payout: the judgement of its releaser against the press of another person (G-COM-005-23), and a report of a payout that names nobody;
- whether a person's closing of an item came after the call could still answer (`isCheckByPerson`): a time window. After a clock was set back it can refuse such a closing, and then the next request waits for a newer look;
- which report a closing covers when it is saved beside one: a person closes an item while the transaction of a report that joins no request is not yet committed. The report may take its number before the closing and appear after it, so it can look dealt with although the person never saw it. That was so before this change. A report that joins a request is safe, because both take the request's lock;
- a transaction that is itself under way at the moment the clock is set back;
- the clock of the application, which dates what people do. It orders no report. The database refuses a row whose own times are the wrong way round, for example a refund that ended before it was asked for; then nothing is written and the step is tried again.

Those that order two things are left for the lead to judge before live keys.

**Broken by hand:** with every order made from the time again, 13 of the 21 Commerce tests named G-COM-005-39 fail and all 3 in the payment record. The other eight hold for another reason as well (a second rule refuses, or they are about the counter itself). After the review, each of fourteen changes to EO-6 to EO-9 fails a test: a check whose start is not known counts as proof, clears a doubt, is not replaced, or is not seen as the newest; and a report of a failed refund is looked at the wrong way round. Seven more, to EO-11, fail a test each. Of five more, four fail a test: a look of the version before the counter contradicts no report about a payout, or hides an earlier look; and the looks and reports about several holds of one request ordered by their times. The fifth, that such a look counts as showing a hold gone, changes nothing, because of the order: a look of the version before has no number for its start, so every report that has a number counts as later than it.

RC = `refund-checks`, RF = `refund-failed`, RD = `refund-duplicates`, NT = `not-taken`, EH = `every-hold`, WH = `wrong-hold`, RH = `replacement-hold`, DF = `dispute-facts`, PO = `payouts`, PE = `pending-hold`, PC = `calls` in `platform/payments`, each `.integration.test.ts`.

# Box 4: whose a payout is, when that is not clear (G-COM-005-56, G-COM-005-57; 2026-12-30, its own pull request)

Tier HIGH (money). Test money only. No migration, no new permission, no new published field. **Recommended option taken under the part-owner's standing instruction.**

| # | Rule |
| --- | --- |
| PN-1 | A payout can be known for a request in four ways: the call that a report joins, the report's own key, the payout's own data at the provider, and what the request's own call answered. When they do not name the same request, no rule picks one: the report proves nothing about any of them. The same for the own answers of two or more requests that name one payout, also when no report comes |
| PN-2 | No request that is named may be asked for or sent again until it is settled. A report locks all of them, the oldest first, until it is saved; a send that is being claimed waits for it |
| PN-3 | Each payout of Fixora that is named has one open alert, shared by its requests and opened in one transaction (TP-1 of the alerts plan). The same when the report joins the call of one of them: the other payouts are told then |
| PN-4 | The payout's own data is kept only when it names a payout request to the company whose account sent the report, and, beside a key, when Fixora knows that key too. Anything else is stored as `UNCLEAR`, as before, and is never believed |
| PN-5 | **At the provider:** staff ask about each request (`ReconcilePayout`, the account's whole list where it is needed), and another person confirms. The request that the payout belongs to is settled first; the payout then says nothing about the others any more. A name that is said again after that opens it again. When the provider's own data is wrong, it is corrected there first |
| PN-6 | **For a payout that is `RELEASED` or `PAID`** and more than one payout is known for its request: the alert cannot be closed by one person. It ends by PN-5, or by two people outside Fixora (`docs/implementation/FIX-COM-005-alerts-plan.md`). A new report or answer after that opens it again |
| PN-7 | What counts is when the alert was closed, not when it was opened: a statement of the two falls with anything that is reported in between, so both knew all of it |
| PN-8 | **Cases from before.** The regular check looks through the requests that a report was not applied to, page by page, and opens an alert for one that still waits and has none. Not for one that agrees, nor for one that two people have settled. Reports stored as `UNCLEAR` beside a key keep their request held; staff see the alert, ask the provider, and two people settle it |
| PN-9 | G-COM-005-57: the alert that a company's pay waits stays while that pay waits |

**Order of the locks.** The requests, the oldest first; then the company (`lockPayoutReports`); then the provider's object, the payment and the item. The steps of two people take the request, the payment and the item, in that order. No provider is called while a lock is held.

**Limits.** An alert from the regular check comes with its next run while at most 100 requests are listed; with more, page by page, 100 in each run. So does the one for a request that only another request's own answer put in doubt: no report comes that could tell of it. The list of that check takes about 2 seconds at 20,000 payouts (G-COM-005-61); a page of 100 requests then takes 1 to 2 seconds, because each read of a judgement is done once (`read-once.ts`).

**Broken by hand:** 24 changes to these rules, one at a time; each fails a test.
