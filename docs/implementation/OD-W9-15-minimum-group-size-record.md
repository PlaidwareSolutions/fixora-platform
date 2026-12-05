# OD-W9-15 - Implementation Record (minimum group size of 10 composed; G-INT-006-1 settled)

**Decision built:** OD-W9-15, decided by the owner on 2026-12-02 (decision card; recorded by the Management lane): **B with N = 10**, at service region or market level only. Counsel has not reviewed the number.
**Requirement:** none completes here. This amends the delivered FIX-INT-002 and FIX-INT-006 reads. Review tier **HIGH** (privacy of derived, person-linked data).
**Plan gate:** removed by the owner (2026-10-31); the recommended options below are adopted and built, marked **lead-adopted**. The lead may overturn any in review.
**Binding:** OD-W9-15 (10; nothing finer than a service region), OD-W9-14 A (consenting homeowners only; a withdrawal deletes), FIX-INT-002 D-6, FIX-INT-006 D-3 and D-5, register entries G-INT-006-1, OD-INT-002-02 and G-INT-002-1.

## 1. What is switched on, and what is not

| Read | Counts | After this change |
| --- | --- | --- |
| `GetModelEvaluationAgreement` | Homeowners, each once, by their latest evaluation under the set | The owner's 10 applies, by rules R-1 to R-4. `minimum_group_size` 10, `rounded_to` 10 |
| `GetMetric`, `GetGeoDensity`, `GetDashboardProjection` (and the `minimum_group_size` of `ListAnalyticsCatalog`) | Canonical events per market or service region; no fact holds a household | First change (#691): still withheld. Second change, after the owner answered G-INT-002-1: the owner's 10 applies to event counts, by rules E-1 to E-4 of section 3. `minimum_group_size` 10 |

**This read is live, not dormant.** The worker already binds the consent reader of OD-W9-14 (`apps/worker/src/intelligence-composition.ts`), so wherever the worker runs and homeowners have granted the consent, evaluation records exist and this change shows real figures once a group reaches 10. A set below 10 (or with none) now answers `BELOW_MINIMUM_GROUP_SIZE` instead of `MINIMUM_GROUP_SIZE_UNDECIDED`.

## 2. The rules of the agreement answer (G-INT-006-1; all lead-adopted)

| # | Rule | Why | Rejected |
| --- | --- | --- | --- |
| R-1 | **Each homeowner counts once**, by their latest evaluation under the set (`subject_user_id`; latest by `predicted_at`). Every figure is therefore a number of homeowners, and one homeowner moves any count by at most one. A figure is shown only when every group it is made of holds at least 10: the evaluated; for agreement those that agreed and those that did not (the complement, OD-INT-002-02 A); the technician-confirmed. A zero is a small group | The owner's number is about homes. One homeowner with twelve evaluated cases is a group of one, and if their records were all counted, their withdrawal would move a figure by twelve and one homeowner could dominate a rate (independent review, Major 2). The record already names its homeowner, so no new key is stored | Counting records (FIX-INT-006 D-3 as first built); gating on homeowners while showing records (first draft of this change) |
| R-2 | **Every shown count is rounded down to a multiple of 10** (`rounded_to`), the two terms of the agreement each on its own. Since both parts of the agreement reach 10, its numerator is from 10 to the denominator less 10 | Two figures of one answer then differ by a range ten wide either way and never by an exact small number (evaluations minus reviewed, evaluations minus confirmed), which says no more than "fewer than 10" may say. The rounding base is the owner's number, so no new value is invented | Withholding `evaluations` whenever the not-reviewed are fewer than 10: once nearly every case is reviewed, that hides either the total or the agreement for good. Scaling the agreeing part to the rounded total and rounding to nearest (first draft): the share has thresholds between multiples, so one review could move the numerator by 10 and its direction told the outcome (independent review, Major 1) |
| R-3 | **The same rounding answers reads at two instants.** One review, one confirmation or one withdrawal changes a shown figure only when that figure's own count crosses a multiple of 10 (limit L-1), and then by 10 | The counts are live and the read is not audited (FIX-INT-006 D-5) | A stored daily snapshot (it would outlive a withdrawal, FIX-INT-006 D-7); a period filter (a day with one review is still a difference of one) |
| R-4 | The reasons are unchanged (`BELOW_MINIMUM_GROUP_SIZE`); `rounded_to` is one additive, required field of the answer | A client must be able to say the figures are rounded | A new `status` |

**Limits, stated plainly.**

- **L-1 A crossing is visible.** Someone who reads the same set repeatedly sees a figure step by 10 at the moment its count crosses a multiple, and so learns that one event happened about then; if it is the agreement's numerator that steps, that a review agreed. The same holds at the threshold itself: a figure appears when its group reaches 10 homeowners, so a reader who knows an evaluation just landed learns whether that homeowner was new to the set. Any threshold has this. Closing it needs stored, periodically frozen figures, which conflicts with deletion on withdrawal. Registered as G-INT-006-2.
- **L-2 Homeowner, not home.** The key is the consenting homeowner. Two homeowners of one home count as two; one homeowner with two homes counts as one. No home key is stored in `intelligence` (section 18: minimize).
- **L-3 Precision.** 37 of 52 reads 30 of 50 (60% for 71%); 19 of 29 reads 10 of 20; 370 of 520 reads exactly. The shown rate can be off by up to a third at the smallest sizes and the error shrinks with volume. A small sample is shown coarsely on purpose, and a client should say the figures are rounded down.
- **L-4 Latest evaluation only.** A homeowner's earlier evaluations under the same set are not in the figures. When a new evaluation replaces a reviewed one, that homeowner leaves the reviewed until the new one is reviewed.

## 3. Event counts (G-INT-002-1, decided by the owner on 2026-12-02)

The first change kept every metric value withheld, because a metric value counts events, ten events can be one household, and no fact holds a household to count with (G-INT-001-1, by design). The question was put to the owner on a decision card. **The owner chose: yes, 10 events, rounded to tens**, with the consequence on the card: "Ten events can come from fewer than ten homes." Record: `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-int-002-1-event-counts.md`. Counsel has not reviewed it.

The second change composes `eventCountMinimumGroupSize` 10 with OD-INT-002-02 A (lead-adopted) built for the metric reads:

| # | Rule | Why |
| --- | --- | --- |
| E-1 | Every term of a value reaches 10 (a count; a ratio's numerator and denominator). A zero is a small group | The primary rule (FIX-INT-002 D-6) |
| E-2 | **Complement.** When a ratio's numerator is no larger than its denominator, the remainder reaches 10 too | 91 of 100 holds a group of 9. A numerator above its denominator is no part of it and has no remainder |
| E-3 | **Secondary suppression.** A market total is withheld while any service region value of the same metric version, period and market (or naming no market) has a smallest group below 10 | The total less the shown regions would bound the withheld one. Withholding the total is the simplest rule that never reveals it; it costs a total whenever one region is small |
| E-4 | Every shown term is rounded down to a multiple of 10 | The owner's choice. It also means a total and its regions never subtract to an exact number |

**Limits.**

- **L-5 Events are not homes.** A shown 10 may be one household's ten events. Accepted by the owner on the card.
- **L-6 The part of a total not covered by shown regions.** E-3 looks only at region values that exist. A market total beside regions that all reach 10 is shown even when another region of the market had no event in the period (it has no row), or when some events of the market carry no region; the rounded figures then bound that remaining part to a band (for example 0 to 9), never to an exact number. A region value that names no market is counted under every total of its period (fail closed). Today every value is per market only (G-INT-004-3), so no region value exists yet; when events carry a region, this is to be revisited (registered as G-INT-002-2).
- **L-7 Periods are closed days.** `ComputeMetrics` computes closed UTC days, so a value does not move between reads except after a rebuild or an erasure of source events; no live differencing as in L-1.

## 4. Built

- `domains/intelligence`: `MINIMUM_GROUP_SIZE = 10`, `EVENT_COUNT_MINIMUM_GROUP_SIZE = null`, `roundedDown`, `agreementValues` (pure, unit-tested at the boundary); `countAgreement` counts each homeowner once, by their latest evaluation, in one statement; the metric reads use the event-count minimum.
- `apps/api`, `apps/worker`: compose `MINIMUM_GROUP_SIZE` (10) and, in the second change, `EVENT_COUNT_MINIMUM_GROUP_SIZE` (10). The API's composition test pins both.
- Second change: `displayedValue` holds E-1, E-2 and E-4 and takes the smallest group of the regions under a market total (E-3), which `listValueSummaries` computes in the same statement (`smallestRegionGroup`).
- Contract: `ModelEvaluationAgreementResponse.rounded_to` (additive); descriptions of the five analytics reads.
- `apps/management`: only the fixtures and the stub carry the new field. The wording on `/manage/ai` and on the analytics pages is the Management lane's (the standing sentence "until the owner names the smallest group" is now out of date).
- No migration, no event, no permission, no ADR.

## 5. Evidence

Filled in by the pull request description: unit tests of the rules (boundary, and sweeps of R-2 and R-3 over every small set), the repository count with one homeowner in three records, the API route withheld at the bootstrap's 10 and shown at a composed 5, the authorization matrix.

## 6. Independent review (tier HIGH)

One independent review of the first draft. Major 1 (the scaled numerator stepped inside a multiple and told a review's outcome): fixed by R-2 as now written. Major 2 (groups gated in people but shown in records): fixed by R-1 as now written. Major 5 (the record called the read dormant; the worker binds the consent reader): section 1 corrected. Minors and nits: the threshold transition added to L-1; the pure rule refuses a part above its group; sweep tests for R-2 and R-3 and a minimum of 1; contract and comment wording corrected. Left for the Management lane: `/manage/ai` does not yet say the figures are rounded down.

A second independent review covered the event-count change (section 3): no Major finding. Answered: a region value naming no market now withholds every total of its period (m2); the SQL mirror of `smallestGroup` is tested shape by shape, and the region rule through the dashboard read (m3, m4); L-6 and G-INT-002-2 widened (m1). Not built: the metric answers carry no `rounded_to` field; the rounding base is their `minimum_group_size`, which the contract descriptions state, and the Management lane words it (m5).

## 7. Delivery note

This branch also carries the three FIX-PLAT-011 commits and the architecture-split fix (a branching slip on 2026-12-03, disclosed in the pull request description). FIX-PLAT-011 is delivered by its own pull request; whichever merges first, the other's diff on those files reduces to nothing.
