# Contractor Agreement, Interim Version `INTERIM-2026-11`

> **INTERIM — pending counsel review. Test environments and internal alpha only. No real contractor or homeowner may see or accept this wording.**

| Record | |
| --- | --- |
| Register item | OD-W3-01 (interim adopted, founder round 16, 2026-11-14) |
| Version label | `INTERIM-2026-11` |
| Status | Draft by engineering; owner review required before activation |
| Supersession | Retired when counsel's wording arrives as the next governed version |
| Counsel questions | Does not answer counsel annex A-1 to A-4; says nothing counsel has not been asked |

## Agreement

**1. Parties.** This agreement is between the contractor company that accepts it (the "Contractor") and Plaidware Solutions LLC, which operates the Fixora platform ("Fixora").

**2. Independent business.** The Contractor is an independent business. Nothing in this agreement creates an employment, agency, partnership or joint-venture relationship between Fixora and the Contractor or any of its technicians. The Contractor decides how its work is done and which of its people do it.

**3. What Fixora is.** Fixora is a marketplace facilitator. It provides diagnosis tools, matching, scheduling and payment rails. Fixora is not a contractor, does not perform home-repair work, and is not a party to the service contract between a homeowner and the Contractor.

**4. Licenses.** The Contractor represents that it and each technician it registers on the platform hold every Texas license, registration or credential required by law for the trades the Contractor registers, and will keep them current. The Contractor will add or confirm credentials on the platform as the platform requires.

**5. Insurance.** The Contractor will maintain commercial general liability insurance of at least $1,000,000 per occurrence and $2,000,000 in the aggregate, and will keep proof of it current on the platform. Other cover and proof standards are reserved for counsel's version.

**6. Law and policies.** The Contractor will comply with applicable law and with the Fixora platform safety policies as published to contractors.

**7. Data.** Personal data of homeowners and technicians that the Contractor handles through the platform is handled as described in the Fixora privacy notice.

**8. Ending the agreement.** Either party may end this agreement at any time by notice. Work already accepted is completed or handed off in an orderly way, as the platform directs.

**9. Governing law.** The laws of the State of Texas govern this agreement.

**10. Reserved for counsel's version.** Indemnities, limitation of liability, dispute resolution or arbitration, fees and commissions, workers' compensation, auto and other insurance, additional-insured status, background-check terms, and records retention. Nothing in this interim version addresses them.

---

## Owner review flags

- Clause 5: the limits are the round 16 interim values (OD-W3-03). The proof standard (certificate or carrier verification) and additional-insured status are not stated.
- Clause 4 "as the platform requires" points to the interim credential list (OD-W3-02), the cited evidence file `texas-trade-licensing-evidence-2026-11.md`.
- Clause 8 says nothing about payment for work in flight. Money terms are reserved.
- Clause 6 refers to "platform safety policies as published to contractors". No such published document exists yet.

---

## Appendix: Mechanics (what activation requires)

What the code does today (sources: `domains/marketplace-supply/src/contracts/application.ts` option `agreementVersion`; `application/commands/contractor-commands.ts`, `acceptContractorAgreement`; `apps/api/src/routes/supply.ts`; `apps/contractor/src/components/company-profile.tsx`).

| Item | Fact |
| --- | --- |
| Version label | Supplied by the Supply application option `agreementVersion` (a function returning the label or null). The label must match `VERSION_LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/`. `INTERIM-2026-11` fits. A throwing or malformed source reads as "none". |
| Current wiring | The bootstrap passes `interimAgreementVersion(APP_ENV)` (`apps/api/src/composition/supply.ts`): `INTERIM-2026-11` outside production, `null` in production, where the agreement stays `NOT_AVAILABLE`. Wired 2026-11-15 after the owner's review merge (#328). |
| Activation | A reviewed change to the composition that returns `INTERIM-2026-11` only when the environment is not production (Development, Staging, tests), and keeps `null` in production. Production must keep refusing; no real contractor may be offered it. |
| Read route | `GET /contractors/:contractorId/agreement` (`getContractorAgreement`, permission `contractor.read`). Answers `NOT_AVAILABLE`, `PENDING` or `ACCEPTED`, the active label and the latest acceptance. Never carries wording. |
| Accept route | `POST /contractors/:contractorId/agreement/acceptance` (`acceptContractorAgreement`, permission `contractor.agreement.accept`, held only by the contractor administrator; staff cannot accept for a company). With no active version: 422 `SUPPLY_AGREEMENT_NOT_AVAILABLE`, nothing written. A label that is not the active one: `SUPPLY_AGREEMENT_VERSION_STALE`. |
| What acceptance stores | The label, the accepting person and the server time, one record per company and version, never updated, plus an audit event `contractor.agreement.accept`. It never stores wording. |
| Where wording would render | Nowhere yet. The contractor-web `AgreementPanel` shows the label and an Accept button only. A "read before accepting" surface (and a wording source) is a hand-off for the requirement that adopts wording. Until then, the text above lives only in this repository. |
| New version | A new label reads as `PENDING` again and the earlier acceptance stays as history. Whether the earlier acceptance must be repeated is an open hand-off in the OD-W3-01 entry. |
| What it gates | In code today, nothing: no eligibility or activation check reads acceptance. FIX-CON-002 records acceptance; the interim makes the onboarding flow and the FIX-VS-003 Part 2 proof run end to end. |
| Supersession | Counsel's wording arrives as the next governed label; the interim label stops being returned by the composition. |
