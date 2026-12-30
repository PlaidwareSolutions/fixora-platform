# G-COM-002-5 and G-COM-004-9: a refused key is seen, and a payment report can be found (plan)

**Register:** G-COM-002-5 (readiness line Z-36) and the part of G-COM-004-9 left open (Z-37). **Requirement:** FIX-COM-002, FIX-COM-004 and FIX-OPSW-008 follow-up; no requirement changes its state. **Review tier:** HIGH: money, an external provider, and one new field in the staff contract. No migration and no new permission. Test money only; no environment composes a payment provider.

## 1. The two gaps in one example

Somebody withdraws the payment key by mistake. A staff member presses "Check with the provider" on a payment, and Fixora only says that the answer is not known, as it does on a slow day. Nobody learns that every question is refused. The next day the provider reports a refund of $87 that matches no payment. The item says "a refund", and nothing that helps a person to find it there.

## 2. Decisions

- **V-1. Every read the API makes is watched, at one place.** `watchProviderReads` (`apps/api/src/composition/provider-read-alert.ts`) wraps the composed ports; Commerce is unchanged. Whatever is not a money call is a read, so one added later is watched too. That includes the few reads a homeowner's or a company's own request causes: a wrong key shows there as well.
- **V-2. The counter** `payment_provider.read_failures` has two labels: the read's method name and one of the four stable codes. Anything else counts as `PROVIDER_OUTCOME_UNKNOWN`.
- **V-3. The alert is one record on the existing Job failures list**, `commerce-staff-provider-reads`, at the first `PROVIDER_REJECTED` or `PROVIDER_INVALID_RESPONSE`: waiting mends neither. No number is chosen (OD-W11-22 sets none). `PROVIDER_UNAVAILABLE` and `PROVIDER_OUTCOME_UNKNOWN` are counted only; the worker's check tells staff of a lasting outage (G-COM-002-31).
- **V-3a. A wrong key counts as the refusal it is** (added after the first run against the provider's test mode, 2026-12-29). Stripe refuses a wrong key (401) and an account the key may not use (403) without its request id. ADR-0021 SC-8 therefore keeps the unclear code, and that stays: for a money call nothing proves that Stripe did not act. The adapter now marks such a failure when the error has Stripe's own shape (`accessRefusedFailure`), and the watch counts and records it as `PROVIDER_REJECTED`. An outage, or something in between that answers in its own words, is not marked. The four codes, the caller's answer and every payment rule are unchanged.
- **V-4. The next read the provider answers closes it**, whichever read it is.
- **V-5. It counts and tells, nothing else.** The record is written in its own transaction; one that cannot be written leaves a log line and changes neither the answer nor the failure. Counter, log line and record hold no reference, payment, account, person or key.
- **V-6. The staff list of open items gains `provider_record`**: reference, amount and time of the report behind the item, or `null` when no report opened it. Everything was stored already. The reference is confidential: the list needs `payment.staff-read`, and a test holds that no other operation publishes the field. This narrows the earlier rule that no answer holds a reference to this one staff read.
- **V-7. The Operations app shows it in words** in the list and in the form that closes an item, and never sends it to its reports.

## 3. What stays open

- A key refused with a permission error and one payment the provider refuses share a code. The runbook tells them apart by asking about a second payment.
- While one payment is refused and others are answered, the record opens and closes in turn. The counter keeps every failure.
- An answer the adapter accepts and the payments package then refuses counts as answered. The adapter of today checks its answers itself.
- An alert shows only after somebody's request asked the provider, or by the worker's own check. No message is sent to anybody.
- The page of one payment does not show the provider's record; the list does.
- The worker's own check sees a wrong key only as silence (`PROVIDER_NOT_ANSWERING`): after five counted failures at least 30 minutes apart, so two hours or more, and only while it has an unfinished request or a new charge to ask about. The record of this plan opens at the first question.
- The tests replay the answers that Stripe gave in its test mode. The record itself has not been seen with a real key: try it once where the provider is first switched on.

## 4. Tests

`provider-read-alert.integration.test.ts` (real database), the staff `READ` in `commerce-matrix.integration.test.ts`, `unmatched-items.integration.test.ts`, the published contract in `commerce.test.ts`, `payments.test.tsx` and the browser test `payments.spec.ts`.
