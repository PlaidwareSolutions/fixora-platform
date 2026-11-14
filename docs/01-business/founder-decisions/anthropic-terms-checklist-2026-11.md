# Anthropic published-terms checklist against the five written criteria (OD-W2-09, owner self-review)

Prepared 2026-11-14 by a Claude model (Anthropic). **Disclosure:** the provider reviewed here is Anthropic, and the model that prepared this file is Anthropic's. The file records what the published pages say and makes no recommendation beyond round 16. Founder round 16 (`founder-round-16.md`) decided that the owner reviews Anthropic's published commercial terms against the five written criteria and accepts them directly; only synthetic test media flows until counsel confirms; counsel review remains the gate for customer media.

All pages were read on **2026-11-14**. Prices are USD as published. Nothing here is legal advice.

## 1. The criteria (from OD-W2-01 and OD-W2-09)

(1) A contract meeting FD-14 statement 7 in writing: an AI vendor may keep customer media for safety and abuse monitoring for at most 30 days, under contract, never for training. (2) US processing. (3) A data-processing agreement. (4) No training on inputs. (5) A documented deletion route. Plus a price Fixora can model: model `claude-sonnet-5-5` (ADR-0016), $50 per month ceiling (OD-W2-12).

Legend: PASS = published text meets it. FAIL = published text says otherwise. NEEDS-OWNER-READING = text is partial, split across documents, or depends on a request.

## 2. Documents read

| Document | URL | Version or date shown |
| --- | --- | --- |
| Commercial Terms of Service | https://www.anthropic.com/legal/commercial-terms | Effective Jun 17, 2025 (as shown on the page) |
| Data Processing Addendum | https://www.anthropic.com/legal/data-processing-addendum | Effective Feb 24, 2025 |
| Commercial DPA explainer | https://privacy.claude.com/en/articles/7996862-i-am-a-commercial-customer-how-do-i-view-your-data-processing-addendum-dpa | undated |
| Commercial data retention | https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data | undated |
| Model training | https://privacy.claude.com/en/articles/7996868-is-my-data-used-for-model-training | undated |
| API and data retention | https://platform.claude.com/docs/en/manage-claude/api-and-data-retention | undated |
| Data residency | https://platform.claude.com/docs/en/manage-claude/data-residency | undated |
| Pricing | https://platform.claude.com/docs/en/about-claude/pricing | undated |
| Sub-processor list | https://www.anthropic.com/subprocessors (redirects to trust.anthropic.com/subprocessors) | not read |

## 3. Criterion by criterion

### 3.1 Criterion 1: a contract meeting FD-14 statement 7 (30 days, under contract, no training)

Status: **NEEDS-OWNER-READING, with a gap that reads as FAIL for flagged content.**

- **Default retention.** Retention page: "we automatically delete inputs and outputs on our backend within 30 days of receipt or generation." Exceptions: Files API storage under customer control, and cases where "you and we have agreed otherwise".
- **API docs wording differs.** They say "Conversation content (your prompts and Claude's outputs) is not retained by default; the exception is Covered Models, which require 30-day retention." Covered Models are Fable 5, 5.1, 5.2 and Mythos 5, 5.1, 5.2. `claude-sonnet-5-5` is not on that list. The two pages are not identical in wording; counsel should reconcile them.
- **Flagged content.** Retention page: if automated trust-and-safety systems flag a chat, "We retain inputs and outputs for up to 2 years", and classification scores "up to 7 years." API docs ("Retention regardless of arrangement"): "Even with ZDR or HIPAA arrangements in place, Anthropic may retain data where required by law or where it has been flagged... if a chat or session is flagged, Anthropic may retain inputs and outputs for up to 2 years." This exceeds the 30-day cap in FD-14 statement 7 for flagged content, and the published pages offer no way to cap it. The DPA (section H.1) also allows retention "to combat harmful use of the Services."
- **Contract text.** The Commercial Terms set no retention period. They treat Customer Content as the customer's Confidential Information, to be destroyed "promptly upon request", except where law requires retention or copies sit in automated backups (section E.4, as read through the page reader).
- **Changes.** Anthropic may update the terms effective 30 days after posting or notice; other amendments must be in writing and signed by both parties (section M.3). A 30-day cap on flagged content would therefore need a signed amendment.
- **ZDR.** "To request ZDR for your organization, contact the Anthropic sales team." It is per organisation. ZDR is not self-serve. It does not remove the flagged-content exception above. Sonnet 5.5 is eligible for ZDR on the data-residency page (only Covered Models are excluded). The Batch API (29-day retention) and Files API (kept until deleted) are not ZDR-eligible.

### 3.2 Criterion 2: US processing

Status: **PASS if configured; NEEDS-OWNER-READING on where the guarantee lives.**

- **Setting.** `inference_geo`: `"global"` is the default ("Inference may run in any available geography"); `"us"` means "Inference runs only in US-based infrastructure". Set it per request, or set `allowed_inference_geos` and `default_inference_geo` on the workspace in the Console (Data residency page). The response `usage.inference_geo` reports where it ran.
- **Model.** Supported list includes `claude-sonnet-5-5` on the Claude API.
- **Workspace geo.** Controls data at rest and endpoint processing such as image transcoding. Set at workspace creation, cannot be changed afterward; `"us"` is the only available value.
- **Tier.** The pages read do not describe `inference_geo` or workspace geo as enterprise-only or requiring a sales request. A paid plan requirement was not stated either way. UNVERIFIED for any account-level gating; the Console check at signup settles it.
- **Cost.** US-only inference is 1.1x the standard rate on all token categories.
- **Gap.** Neither the Commercial Terms nor the DPA states where processing takes place; both defer to the sub-processor list. The guarantee sits in product documentation, which Anthropic can change, not in the signed contract. Counsel may want it written into the order or an amendment.
- **Sub-processors.** The list was not read (redirect). Locations UNVERIFIED.
- **Audio and video.** The vision page lists image input; no audio or video input was found on it. This is not one of the five criteria. See OD-W2-01 for native audio and video handling.

### 3.3 Criterion 3: a data-processing agreement

Status: **PASS** on the published text.

- Commercial Terms section C: data submitted through the Services "will be processed in accordance with the Anthropic Data Processing Addendum", incorporated by reference.
- Anthropic's explainer: the DPA is "automatically incorporated into our Commercial Terms of Service" and accepting the terms means accepting the DPA. No separate countersignature is described. Whether a signed copy can be requested was not stated.
- DPA content read: general authorisation for listed sub-processors (Schedule 4); new ones on "reasonable notice" with a 15-day objection window, no fixed notice period; breach notice within 48 hours; return or deletion within 30 days of termination (section H.1); data-subject-request assistance (section D); annual external audits, customer audits limited to one in 12 months (section F); EU, UK and Swiss transfer clauses by reference.
- Applies only where Fixora contracts under the first-party Commercial Terms. On Amazon Bedrock or Google-managed Vertex the cloud provider is the processor and its terms govern.
- Texas privacy-law fit and any HIPAA or BAA question: not assessed here.

### 3.4 Criterion 4: no training on inputs

Status: **PASS** on the published text.

- Commercial Terms section B: "Anthropic may not train models on Customer Content from Services." Customer retains rights to Inputs and owns Outputs.
- Training page: "we will not use your inputs or outputs from our commercial products" to train models; covers the Anthropic API. Exceptions: feedback or bug reports submitted explicitly, and data the customer "otherwise choose[s] to allow". API retention page: "Retained data is never used for model training without your express permission."
- The training page does not say whether flagged content is used for safety classifiers. UNVERIFIED; counsel may ask.

### 3.5 Criterion 5: a documented deletion route

Status: **NEEDS-OWNER-READING.**

- Automatic deletion within 30 days by default (3.1). Files API: delete explicitly via the Files API. Contractual route: destruction of Confidential Information "promptly upon request" (Commercial Terms E.4), and return and delete within 30 days of termination (DPA H.1).
- The API data page says to "contact your Anthropic account representative to discuss deletion options for non-ZDR features". No self-serve per-request deletion route for retained Messages API content was found. UNVERIFIED whether a customer can force earlier deletion of ordinary (non-flagged) content.
- Flagged content (2 years) is not covered by a customer deletion route in the pages read.

### 3.6 Price Fixora can model

Status: **PASS.**

| Item | Published per MTok (read 2026-11-14) |
| --- | --- |
| claude-sonnet-5-5 base input | $2 |
| claude-sonnet-5-5 output | $10 |
| 5-minute cache write / 1-hour cache write | $2.50 / $4 |
| Cache hit or refresh | $0.10 |
| Batch API input / output (50% discount) | $1 / $5 |
| US-only inference (`inference_geo: "us"`) | 1.1x all categories: about $2.20 input / $11 output |

- The 1M-token context window is included at standard pricing on Claude 4.6 and later models other than Haiku 5.5.
- Image, audio and video token counts were not extracted; the pricing page states tokens, not a separate media price. A worked example is left to FIX-VS-002.
- Ceiling arithmetic only, no volume assumed: at $50 per month, US-only output tokens at $11 per MTok cap output at about 4.5 million tokens a month if input were free, so the ceiling is binding on volume, not on the rate card.

## 4. Summary table

| Criterion | Status | Main basis |
| --- | --- | --- |
| 1. FD-14 statement 7 in writing | NEEDS-OWNER-READING (flagged content: up to 2 years, outside the 30-day cap) | Retention pages; DPA H.1; Terms M.3 |
| 2. US processing | PASS if `inference_geo: "us"` is set; guarantee is in docs, not in the contract | Data residency page |
| 3. DPA | PASS | Terms section C; DPA effective Feb 24, 2025 |
| 4. No training | PASS | Terms section B; training page |
| 5. Deletion route | NEEDS-OWNER-READING | Retention page; Terms E.4; DPA H.1 |
| Price | PASS | Pricing page |

## 5. What the owner must click or sign (sequence, none done here)

1. Create or confirm the Anthropic organisation and workspace under the business account. Create a new workspace with workspace geo `us` (it cannot be changed later).
2. In the Console data-residency settings, set the workspace `allowed_inference_geos` to `["us"]` and `default_inference_geo` to `"us"`.
3. Accepting the Commercial Terms is the DPA acceptance; there is no separate signature (explainer page). Save a dated copy (PDF) of the Commercial Terms and the DPA as accepted.
4. Optional: request ZDR through the Anthropic sales team (contact form). It is per organisation and does not remove the flagged-content exception.
5. Set the spend limit in the Console to the $50 monthly ceiling (OD-W2-12). Console limit controls were not read here.
6. Record the review in the OD-W2-09 row, referencing this file. Only synthetic test media flows until counsel confirms.

## 6. For counsel at review

1. Flagged-content retention (up to 2 years; scores up to 7 years) against FD-14 statement 7's 30-day cap. Can a signed amendment cap it, or may Fixora accept and disclose it in the privacy notice (statement 7 requires disclosure)?
2. Reconcile the two retention statements ("deleted within 30 days" versus "not retained by default").
3. Whether to move the US-processing guarantee from product documentation into a signed order or amendment, since the Terms and the DPA say nothing about processing location.
4. Sub-processor list, locations and the "reasonable notice" and 15-day objection mechanics (list not read).
5. Whether a signed DPA copy is obtainable, and whether the DPA's retention allowances ("combat harmful use") conflict with statement 7.
6. Governing law and venue: California law, binding arbitration in San Francisco under JAMS rules (Terms J.2 and M.7, as read through the page reader). Terms may change on 30 days' notice (M.3).
7. Whether flagged or abuse-review content is ever used for training or classifiers (training page silent).
8. Whether any customer media (home interiors, voices, people) raises biometric, minors or children's-data issues under Texas law; not assessed here.

## 7. What could not be confirmed

- Sub-processor list and locations; whether any account tier gates `inference_geo`.
- Self-serve limits for per-item deletion of retained content.
- Native audio and video input for Claude (not documented on the page read).
- Pages were summarised by an automated reader and may have truncated sections. Quotes marked "as read through the page reader" should be checked against the live page.
- Everything is as read on 2026-11-14.
