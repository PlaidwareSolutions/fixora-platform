# OD-W2-09: Acceptance of the Anthropic Commercial Terms

| Record | |
| --- | --- |
| Date | 2026-11-14 |
| Decided by | Founder (Nawaz), in the owner session of 2026-11-14; the owner's merge of this record's pull request is the in-session confirmation (needs-owner mechanism) |
| Account | The Fixora organization under `solutions@plaidware.com` (the business vendor-account convention, as Stytch and Cloudflare) |
| Documents | `anthropic-commercial-terms-2025-06-17.pdf` and `anthropic-dpa-2025-02-24.pdf`, both filed 2026-11-14 |
| Register | OD-W2-09 (owner self-review, round 16); FD-14 statement 7 as amended 2026-11-14; ADR-0016 |

## The self-review

The owner reviewed the five written criteria against the filed documents in the owner session of
2026-11-14 (`anthropic-terms-review-2026-11-14.md`):

1. **No training on inputs** — met in the contract text (Terms Section B).
2. **Data-processing agreement** — met; the DPA text is filed and read.
3. **Documented deletion route** — met: Terms E.1 and E.4, DPA D and H.1, with the flagged-content
   exception accepted and disclosed by FD-14 Amendment 2026-11-14.
4. **US processing** — met by configuration, not contract: `inference_geo: "us"` and US workspace
   geography are set when the production key is created (the sealing session).
5. **Modelable price** — met; published per-token pricing.

## The acceptance

The Commercial Terms were accepted under the `solutions@plaidware.com` account by electronic
consent at the organization's creation for the AI bake-off, on or about 2026-11-09, and in any
event no later than first API access during the bake-off of 2026-11-09 — the terms' own
effective-date clause makes the agreement effective on the earlier of electronic consent and first
access. The version in force then and now is the filed one, effective 2025-06-17, which
incorporates the DPA by Section C.

## What follows

1. Engineering flips the signed-terms constant in
   `apps/ai-worker/src/analysis/real-provider/config.ts`, citing this record (OD-W2-09, ADR-0016).
2. In the sealing session, at the lead's cue: the production key (the founder's, never the
   bake-off key) is sealed as `DIAGNOSIS_ANTHROPIC_API_KEY`, `DIAGNOSIS_AI_PROVIDER` is set, and
   the US-residency configuration of criterion 4 is applied and noted here.
3. The review triggers run from this acceptance: Terms M.3 (updates on 30 days' notice), the DPA's
   amendment-on-notice, and the 15-day subprocessor objection window (DPA C.3).
