# OD-W2-09: Anthropic Commercial Terms, Filed, with the Self-Review Checklist

| Record | |
| --- | --- |
| Date | 2026-11-14 |
| Action by | The owner (pulled and filed the terms), with the engineering checklist below (round 16 mechanism) |
| Document | `anthropic-commercial-terms-2025-06-17.pdf`: the Anthropic Commercial Terms of Service, effective 2025-06-17, saved from `anthropic.com/legal/commercial-terms` on 2026-11-14 |
| Register | OD-W2-09 (owner self-review adopted, round 16); FD-14 statement 7; ADR-0016 |
| Status | **Open.** The checklist below awaits the owner's acceptance record; the production gate in `apps/ai-worker/src/analysis/real-provider/config.ts` flips only with that evidence |

Round 16 (`founder-round-16.md`) replaced counsel review with owner self-review for this item:
engineering prepares the checklist of the published terms against the five written criteria, and the
owner reviews and accepts. This reading was prepared with a Claude model and the vendor under review
is Anthropic — the same recorded conflict as `ai-vendor-evidence-2026-11.md`; the terms text is
filed beside this record precisely so the owner's review stands on the document, not the summary.

## The five criteria against the filed terms

| # | Criterion | What the filed document shows | Owner action |
| --- | --- | --- | --- |
| 1 | No training on inputs | **In the contract text**: Section B, "Anthropic may not train models on Customer Content from Services" | None: confirm on read |
| 2 | Data-processing agreement | Section C incorporates the DPA by reference; **the DPA text is not yet on file** (the vendor-evidence table read it only via a summary) | Pull the DPA from `anthropic.com/legal`, file it beside this record, read it |
| 3 | Documented deletion route | Sections E.1 + E.4: Customer Content is the Customer's Confidential Information, and Anthropic "will destroy Discloser's Confidential Information promptly upon request" (law and automated back-ups excepted, back-ups staying confidential). The retention pages add deletion within 30 days by default | Decide whether E.4 plus the published route satisfies the criterion |
| 4 | US processing | Not a term of this document: it is the `inference_geo: "us"` and workspace-geography settings (data-residency docs; about 1.1x price, inside the $50/month ceiling at current volumes) | Set both on the Fixora workspace when the key is created; record that the criterion is met by configuration, not contract |
| 5 | Modelable price | Section H points to the published Model Pricing Page; per-token prices are published (vendor-evidence section 3) | None: confirm on read |

**The one honest wrinkle, named plainly:** FD-14 statement 7 says media may be kept for safety
monitoring **at most 30 days**. Anthropic's published retention pages say deletion within 30 days by
default, but content flagged by automated safety systems may be kept up to 2 years. The filed terms
do not cap that exception. Under self-review the owner must do one of: obtain the zero-data-retention
arrangement or a cap from the vendor; or accept the exception and amend FD-14 statement 7's wording
to say so (a founder decision, recorded); or leave OD-W2-09 open. Nothing here chooses.

Also noted: Section M.3 lets Anthropic update the terms on 30 days' notice — worth a review trigger
once accepted.

## What closes this item

1. The DPA text filed and read (criterion 2).
2. The owner's decision on the flagged-content exception (the wrinkle above).
3. The owner accepts the terms under the Fixora account and records what was accepted, when and by
   which account, in this folder.
4. Engineering flips the signed-terms constant with that evidence; only then the production key is
   sealed and `DIAGNOSIS_AI_PROVIDER` set, at the lead's cue (ADR-0016).
