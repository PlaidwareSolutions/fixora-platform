# OD-W2-09: Anthropic Commercial Terms, Filed, with the Self-Review Checklist

| Record | |
| --- | --- |
| Date | 2026-11-14 |
| Action by | The owner (pulled and filed the terms), with the engineering checklist below (round 16 mechanism) |
| Documents | `anthropic-commercial-terms-2025-06-17.pdf` (the Commercial Terms of Service, effective 2025-06-17, saved 2026-11-14) and `anthropic-dpa-2025-02-24.pdf` (the Data Processing Addendum the terms incorporate, effective 2025-02-24, saved 2026-11-14) |
| Register | OD-W2-09 (owner self-review adopted, round 16); FD-14 statement 7; ADR-0016 |
| Status | **Accepted 2026-11-14**: the self-review is complete and the acceptance is recorded in `anthropic-terms-acceptance-2026-11-14.md`. The production gate in `apps/ai-worker/src/analysis/real-provider/config.ts` flips citing that record, in the sealing session |

Round 16 (`founder-round-16.md`) replaced counsel review with owner self-review for this item:
engineering prepares the checklist of the published terms against the five written criteria, and the
owner reviews and accepts. This reading was prepared with a Claude model and the vendor under review
is Anthropic — the same recorded conflict as `ai-vendor-evidence-2026-11.md`; the terms text is
filed beside this record precisely so the owner's review stands on the document, not the summary.

## The five criteria against the filed terms

| # | Criterion | What the filed document shows | Owner action |
| --- | --- | --- | --- |
| 1 | No training on inputs | **In the contract text**: Section B, "Anthropic may not train models on Customer Content from Services" | None: confirm on read |
| 2 | Data-processing agreement | Section C incorporates the DPA by reference, and **the DPA text is on file** (`anthropic-dpa-2025-02-24.pdf`): controller and processor roles (B.1), processing only on documented instructions (B.2), no sale, sharing or combining (B.3), confidentiality duties (B.7), breach notice within 48 hours (G.1), the Schedule 2 security measures (AES-256 at rest, TLS 1.2+, MFA, SOC 2 via trust.anthropic.com) | None: confirm on read |
| 3 | Documented deletion route | Sections E.1 + E.4: Customer Content is the Customer's Confidential Information, and Anthropic "will destroy Discloser's Confidential Information promptly upon request" (law and automated back-ups excepted, back-ups staying confidential). The retention pages add deletion within 30 days by default. The DPA adds Data Subject Request forwarding and assistance (D) and return-and-delete of all Customer Data within 30 days of termination (H.1) | Decide whether E.4, DPA D and H.1 together satisfy the criterion |
| 4 | US processing | Not a term of this document: it is the `inference_geo: "us"` and workspace-geography settings (data-residency docs; about 1.1x price, inside the $50/month ceiling at current volumes) | Set both on the Fixora workspace when the key is created; record that the criterion is met by configuration, not contract |
| 5 | Modelable price | Section H points to the published Model Pricing Page; per-token prices are published (vendor-evidence section 3) | None: confirm on read |

**The one honest wrinkle, named plainly:** FD-14 statement 7 says media may be kept for safety
monitoring **at most 30 days**. Anthropic's published retention pages say deletion within 30 days by
default, but content flagged by automated safety systems may be kept up to 2 years. The filed terms
do not cap that exception. The DPA repeats the exception's contractual face: H.1.b.iii excepts data "necessary to combat harmful use of the Services" from end-of-agreement deletion, with no stated time bound. Under self-review the owner must do one of: obtain the zero-data-retention
arrangement or a cap from the vendor; or accept the exception and amend FD-14 statement 7's wording
to say so (a founder decision, recorded); or leave OD-W2-09 open. **Decided 2026-11-14 (founder, option 2):** the exception is accepted and FD-14 statement 7 is amended to disclose it (FD-14, Amendment 2026-11-14). The privacy-notice wording follows the round-16 interim path until counsel confirms.

Also noted, for a review trigger once accepted: Section M.3 lets Anthropic update the terms on 30
days' notice; the DPA's preamble allows its amendment on notice for data-protection-law changes;
and a new subprocessor arrives with a 15-day objection window (DPA C.3; the list is at
`anthropic.com/subprocessors`, Schedule 4).

## What closes this item

1. Done 2026-11-14: the DPA text is filed beside this record (criterion 2); the owner confirms on
   read.
2. Done 2026-11-14: the flagged-content exception is decided (option 2; FD-14 Amendment
   2026-11-14).
3. Done 2026-11-14: accepted under the Fixora organization (`solutions@plaidware.com`), recorded in
   `anthropic-terms-acceptance-2026-11-14.md`.
4. Engineering flips the signed-terms constant with that evidence; only then the production key is
   sealed and `DIAGNOSIS_AI_PROVIDER` set, at the lead's cue (ADR-0016).
