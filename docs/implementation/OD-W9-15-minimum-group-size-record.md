# OD-W9-15 - Implementation Record (minimum group size of 10 composed; G-INT-006-1 settled)

**Decision built:** OD-W9-15, decided by the owner on 2026-12-02 (decision card; recorded by the Management lane): **B with N = 10**, at service region or market level only. Counsel has not reviewed the number.
**Requirement:** none completes here. This amends the delivered FIX-INT-002 and FIX-INT-006 reads. Review tier **HIGH** (privacy of derived, person-linked data).
**Plan gate:** removed by the owner (2026-10-31); the recommended options below are adopted and built, marked **lead-adopted**. The lead may overturn any in review.
**Binding:** OD-W9-15 (10; nothing finer than a service region), OD-W9-14 A (consenting homeowners only; a withdrawal deletes), FIX-INT-002 D-6, FIX-INT-006 D-3 and D-5, register entries G-INT-006-1, OD-INT-002-02 and G-INT-002-1.

## 1. What is switched on, and what is not

| Read | Counts | After this change |
| --- | --- | --- |
| `GetModelEvaluationAgreement` | Evaluation records, each naming its homeowner | The owner's 10 applies, by rules R-1 to R-4. `minimum_group_size` 10, `rounded_to` 10 |
| `GetMetric`, `GetGeoDensity`, `GetDashboardProjection` (and the `minimum_group_size` of `ListAnalyticsCatalog`) | Canonical events per market or service region; no fact holds a household | Still withheld, `MINIMUM_GROUP_SIZE_UNDECIDED`, `minimum_group_size` null. See section 3 |

No evaluation record exists on main until OD-W9-14's consent reader is bound in an environment, so today the agreement read answers `BELOW_MINIMUM_GROUP_SIZE` for every set (a set with none is a group below 10) instead of `MINIMUM_GROUP_SIZE_UNDECIDED`.

## 2. The rules of the agreement answer (G-INT-006-1; all lead-adopted)

| # | Rule | Why | Rejected |
| --- | --- | --- | --- |
| R-1 | **A group is counted in distinct homeowners** (`subject_user_id`), never in records. A figure is shown only when every group it is made of holds at least 10: the evaluations; for agreement the reviewed, those that agreed and those that did not (the complement, OD-INT-002-02 A); the technician-confirmed. A zero is a small group | The owner's number is about homes. One homeowner with twelve evaluated cases is a group of one. The record already names its homeowner, so no new key is stored | Counting records (FIX-INT-006 D-3 as first built) |
| R-2 | **Every shown count is rounded down to a multiple of 10** (`rounded_to`). The agreement shows the reviewed rounded down, and the agreeing part as its share of that total at the nearest multiple of 10, never none and never all | Two figures of one answer then differ by a range ten wide either way and never by an exact small number (evaluations minus reviewed, evaluations minus confirmed), which says no more than "fewer than 10" may say. The rounding base is the owner's number, so no new value is invented | Withholding `evaluations` whenever the not-reviewed are fewer than 10: once nearly every case is reviewed, that hides either the total or the agreement for good |
| R-3 | **The same rounding answers reads at two instants.** One review, one confirmation or one withdrawal inside a multiple changes no shown figure | The counts are live and the read is not audited (FIX-INT-006 D-5) | A stored daily snapshot (it would outlive a withdrawal, FIX-INT-006 D-7); a period filter (a day with one review is still a difference of one) |
| R-4 | The reasons are unchanged (`BELOW_MINIMUM_GROUP_SIZE`); `rounded_to` is one additive, required field of the answer | A client must be able to say the figures are rounded | A new `status` |

**Limits, stated plainly.**

- **L-1 A crossing is visible.** Someone who reads the same set repeatedly sees a figure step by 10 at the moment a multiple is crossed, and so learns that one event happened about then (not whose, and not its outcome unless the agreement steps too). Closing it needs stored, periodically frozen figures, which conflicts with deletion on withdrawal. Registered as G-INT-006-2.
- **L-2 Homeowner, not home.** The key is the consenting homeowner. Two homeowners of one home count as two; one homeowner with two homes counts as one. No home key is stored in `intelligence` (section 18: minimize).
- **L-3 Precision.** 37 of 52 reads 40 of 50 (80% for 71%); 370 of 520 reads 370 of 520 (the error shrinks with volume). A small sample is shown coarsely on purpose.

## 3. Why event counts stay withheld

Two things stand between the owner's 10 and a shown metric value, and this change builds neither:

1. **G-INT-002-1 (owner).** A metric value counts events. Ten events can be one household. No fact holds a household to count with (G-INT-001-1, by design). Whether 10 may be applied to event counts as they are is put to the owner with this change.
2. **OD-INT-002-02, adopted as A (lead-adopted).** Before any event count is shown, a ratio's complement must reach the minimum and a market total must not reveal a withheld service region. Only the first half exists for the agreement. Today every value is per market only (G-INT-004-3), so the second half has nothing to protect yet, but it must be built before a region value is shown.

So the composition carries two numbers: `minimumGroupSize` (10, people) and `eventCountMinimumGroupSize` (absent on main, which is `null`). A suite composes both to prove the boundaries.

## 4. Built

- `domains/intelligence`: `MINIMUM_GROUP_SIZE = 10`, `EVENT_COUNT_MINIMUM_GROUP_SIZE = null`, `roundedDown`, `agreementValues` (pure, unit-tested at the boundary); `countAgreement` also counts the distinct homeowners of each group in the same single statement; the metric reads use the event-count minimum.
- `apps/api`, `apps/worker`: compose `MINIMUM_GROUP_SIZE` (10). The API's composition test pins 10 and that no event-count minimum is passed.
- Contract: `ModelEvaluationAgreementResponse.rounded_to` (additive); descriptions of the five analytics reads.
- `apps/management`: only the fixtures and the stub carry the new field. The wording on `/manage/ai` and on the analytics pages is the Management lane's (the standing sentence "until the owner names the smallest group" is now out of date).
- No migration, no event, no permission, no ADR.

## 5. Evidence

Filled in by the pull request description: unit tests of the rules, the repository count with one homeowner in several records, the API route at the bootstrap's 10 and at a composed 5, the authorization matrix.
