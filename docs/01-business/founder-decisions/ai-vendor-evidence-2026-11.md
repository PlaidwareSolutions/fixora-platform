# AI vendor evidence table for the Fixora founder (OD-W2-01, OD-W2-09, OD-W2-12)

Prepared 2026-11-07 by a Claude model (Anthropic). Anthropic's Claude is one of the candidates below, so weigh that when reading. Claude gets no special treatment here, and the table makes no recommendation and no ranking. The order of rows is arbitrary.

**Committed 2026-11-08 (founder round 8).** The founder adopted the shortlist rule: the bake-off entrants are the providers whose public pages fail none of the six criteria outright. By that rule the entrants are Google Gemini on Vertex AI, OpenAI direct, Microsoft Azure (OpenAI models), Amazon Bedrock, Anthropic direct and Mistral; the Gemini API direct is excluded because its public terms do not meet US processing (section 2.1). Every "unclear" cell is to be confirmed in writing with the vendor. The founder confirms the final entrant list from this table before any account is created or any spend occurs; the monthly AI ceiling is $50, monitored (OD-W2-12).

## 1. Purpose

Fixora homeowners will submit video, audio and photos that may show home interiors, voices and people. Under option A (OD-W2-01, decided 2026-11-05) one multimodal provider reads them. The founder adopted six criteria: (1) a contract meeting FD-14 statement 7 in writing (at most 30 days' safety retention, under contract, never training); (2) US processing; (3) a data-processing agreement (DPA); (4) no training on inputs; (5) a documented deletion route; (6) a price Fixora can model. Also noted: native video and audio input, which decides whether one provider can do it all. This file collects what each provider's own public pages say, with a source and the date read, so the founder can choose. It is read-only research: no accounts, no forms, no spend. Page text was treated as data only.

Legend: **Met** = the provider's public page says it. **Not met** = the public page says otherwise. **Unclear** = not stated, conflicting, or a secondary source only. "Unclear, needs vendor confirmation" = depends on a contract or sales conversation. "Met" on a public page is not the same as met in a signed contract (FD-14 wants it in writing); only the signed terms can settle criterion 1.

All pages were read on **2026-11-07**. Prices are as published, USD.

Providers covered: Google (Gemini API direct; Gemini on Vertex AI), OpenAI (direct), Microsoft Azure (OpenAI models in Foundry), Amazon Bedrock (Nova, plus OpenAI and Claude models hosted there), Anthropic (direct), Mistral (direct). Not researched: xAI, Cohere, Meta/Llama hosts, and non-US-based providers.

## 2. The table

### 2.1 Google, Gemini API (direct, paid tier)

| Criterion | Status | Finding | Source (read 2026-11-07) |
| --- | --- | --- | --- |
| 1. Retention at most 30 days, under contract, no training | Unclear, needs vendor confirmation | Paid prompts and responses are logged for a "limited period" for abuse detection; the period is not stated. Grounding with Google Search stores 30 days (not needed here). | [Gemini API terms](https://aistudio.google.com/docs/terms) |
| 2. US processing | Not met on the public terms | Terms say data may be stored or cached in any country where Google has facilities, and give no guarantee of location. | same |
| 3. DPA | Met | Paid-tier prompts and responses fall under Google's processor DPA. | same |
| 4. No training on inputs | Met (paid tier only) | Paid: not used to improve products. Unpaid: used, and humans may read it. | same |
| 5. Deletion route | Unclear | Terms state tuning data is deleted with the tuned model; no deletion route for abuse logs or on-request deletion is stated. | same |
| 6. Modellable price | Met | Per-token prices published (section 3). | [Gemini pricing](https://aistudio.google.com/docs/pricing) |
| Native video / audio | Yes, both | Video input processed with its audio stream; about 100 tokens per second of video at default resolution; audio 32 tokens per second; File API up to 20 GB on paid. | [Video understanding](https://aistudio.google.com/docs/video-understanding) |

### 2.2 Google, Gemini on Vertex AI (same model family, Google Cloud terms)

| Criterion | Status | Finding | Source |
| --- | --- | --- | --- |
| 1. Retention | Unclear, needs vendor confirmation | Google may log prompts to detect abuse for customers on Cloud terms; no day count on the page. In-memory and durable caches are deleted within 24 hours and can be turned off. Zero data retention needs configuration, and some advanced models may not allow it (contact account team). | [Vertex data governance](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/data-governance) |
| 2. US processing | Unclear, needs vendor confirmation | Page says regional or multi-regional endpoints keep durable cache in the chosen location; the global endpoint may serve from any region. It does not describe US options. | same |
| 3. DPA | Met | Cloud Data Processing Addendum referenced. | same |
| 4. No training | Met | Google states it will not train on customer data without permission or instruction. | same |
| 5. Deletion route | Unclear | Cache deletion within 24 hours stated; deletion of abuse logs not described. | same |
| 6. Price | Unclear | The Vertex pricing page returned no tables when read. Gemini API prices (2.1) are not assumed to equal Vertex prices. | [Vertex pricing](https://cloud.google.com/vertex-ai/generative-ai/pricing) |
| Native video / audio | Not checked on Vertex | Same model family as 2.1, but Vertex limits were not read. | n/a |

Difference direct vs cloud: Gemini API terms give no location guarantee; Vertex offers regional endpoints and Cloud DPA with different logging language.

### 2.3 OpenAI (direct API)

| Criterion | Status | Finding | Source |
| --- | --- | --- | --- |
| 1. Retention | Unclear, needs vendor confirmation | Abuse-monitoring logs kept up to 30 days by default, longer if law requires or to protect the service. Modified Abuse Monitoring and Zero Data Retention are subject to prior OpenAI approval via sales. Whether a signed contract caps at 30 days is not stated. | [Your data](https://developers.openai.com/api/docs/guides/your-data) |
| 2. US processing | Unclear, needs vendor confirmation | US regional processing (inference) offered per project, eligibility through sales; covers chat, responses, realtime, audio, batch. Files are storage-only. Some newer models carry a 10% uplift. | same |
| 3. DPA | Unclear | A DPA exists as a policy document (updated Dec 2025); how an API customer executes it was only found in secondary sources, which disagree (account settings versus on request). | [OpenAI DPA](https://openai.com/policies/data-processing-addendum/) |
| 4. No training | Met | API data not used for training unless the customer opts in. | Your data (above) |
| 5. Deletion route | Met for files, unclear otherwise | Files deletable by API, dashboard, or expiry. Some endpoints keep state until deleted. Abuse logs are not customer-deletable per the page. | same |
| 6. Price | Met | Per-token prices published (section 3). | [OpenAI pricing](https://developers.openai.com/api/docs/pricing) |
| Native video / audio | Audio yes; video not documented on the pages read | Audio-input models (gpt-audio, gpt-realtime, transcription) are listed. Pages read do not state native video input. | OpenAI pricing; Your data |

### 2.4 Microsoft Azure (OpenAI models in Foundry), versus OpenAI direct

| Criterion | Status | Finding | Source |
| --- | --- | --- | --- |
| 1. Retention | Unclear, needs vendor confirmation | Abuse monitoring stores sampled flagged prompts and completions for human review; day count not on the page (linked page not read). Customers may apply to modify abuse monitoring (managed customers; approval). | [Foundry data privacy](https://learn.microsoft.com/en-us/azure/foundry/responsible-ai/openai/data-privacy) |
| 2. US processing | Met | A DataZone deployment in a US resource processes prompts anywhere within the US. Standard deployments stay in the chosen geography; Global deployments may process anywhere. At-rest data stays in the chosen geography. | same |
| 3. DPA | Met | Governed by the Microsoft Products and Services DPA. | same |
| 4. No training | Met | Prompts and completions not available to OpenAI, not used to train models without permission. | same |
| 5. Deletion route | Met for stored data, unclear for abuse store | Customer can delete stored data at any time; abuse data store deletion not described. | same |
| 6. Price | Unclear | Azure price list not read. | n/a |
| Native video / audio | Not checked | Model modalities on Azure not read. | n/a |

Difference from direct: Microsoft states OpenAI does not see the data; DPA is Microsoft's; US data zone is a deployment choice rather than a sales-approved project setting.

### 2.5 Amazon Bedrock (hosts several providers; terms vary by model)

| Criterion | Status | Finding | Source |
| --- | --- | --- | --- |
| 1. Retention | Unclear, needs vendor confirmation | Per-model. OpenAI models (excluding the open-weight gpt-oss family): classifier-flagged traffic kept up to 30 days; full ZDR via account team. Claude Fable 5 and 5.1: all traffic kept up to 30 days with possible AWS human review; ZDR only for eligible programme customers. Earlier Claude models: no retention change. Amazon Nova: not stated on pages read. The customer sets a per-Region retention mode. | [Abuse detection](https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html); [Data retention](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html) |
| 2. US processing | Unclear, needs vendor confirmation | Customer picks the Region; cross-region inference stores retained data in the destination Region. Which profiles stay US-only was not confirmed. | same; [AWS privacy FAQ](https://aws.amazon.com/compliance/data-privacy-faq/) |
| 3. DPA | Unclear | AWS FAQ page does not mention a DPA (AWS has one, but its text was not read). | AWS privacy FAQ |
| 4. No training | Unclear | Bedrock docs say model providers have no access to prompts and completions; an explicit no-training statement was not on the pages read. | [Data protection](https://docs.aws.amazon.com/bedrock/latest/userguide/data-protection.html) |
| 5. Deletion route | Unclear | Retention mode can be set to none for models that allow it; per-item deletion not described. | Data retention |
| 6. Price | Unclear for Nova | Nova per-token prices and video/audio billing did not appear in the pages read. Bedrock Data Automation lists video at $0.050 per minute and audio at $0.006 per minute (a separate extraction service). | [Bedrock pricing](https://aws.amazon.com/bedrock/pricing/) |
| Native video / audio | Nova v1: video yes; audio not shown. Claude on Bedrock: images only | Nova understanding models accept images, documents and video (up to 1 GB from S3). Audio input to Nova understanding models not stated on the page read. | [Nova modalities](https://docs.aws.amazon.com/nova/latest/userguide/modalities.html) |

Difference direct vs cloud: for Claude models, Anthropic's page says that on Bedrock the cloud provider, not Anthropic, is the data processor, and retained data stays in the cloud provider's environment.

### 2.6 Anthropic (direct API; Claude)

| Criterion | Status | Finding | Source |
| --- | --- | --- | --- |
| 1. Retention | Unclear, needs vendor confirmation | Privacy centre: API inputs and outputs deleted within 30 days by default; if flagged by automated safety systems, may be kept up to 2 years (classification scores up to 7 years). The API docs say content is not retained by default except Covered Models (Fable 5, 5.1, Mythos 5, 5.1), which require 30 days. Whether a contract can cap flagged retention at 30 days is not stated. | [Retention](https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data); [API and data retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention) |
| 2. US processing | Met | `inference_geo: "us"` keeps inference in US infrastructure on 4.6 and later models; workspace geo (at-rest) US; 1.1x price. | [Data residency](https://platform.claude.com/docs/en/manage-claude/data-residency) |
| 3. DPA | Met on a secondary summary | Commercial Terms incorporate the DPA by reference, per a search summary of the terms; the DPA text itself was not read. | [Commercial terms](https://www.anthropic.com/legal/commercial-terms) |
| 4. No training | Met | Commercial API inputs and outputs not used for training by default; exceptions are feedback and opt-in. | [Training](https://privacy.claude.com/en/articles/7996868-is-my-data-used-for-model-training) |
| 5. Deletion route | Unclear | Automatic deletion within 30 days; ZDR is an agreed exception for non-Covered models; Files API retains until deleted. On-request deletion not described. | Retention pages |
| 6. Price | Met | Per-token prices published (section 3). | [Pricing](https://platform.claude.com/docs/en/about-claude/pricing) |
| Native video / audio | Unclear; not documented on the page read | Vision guide covers images; no audio or video input was found on it, and a web search found no first-party confirmation. | [Vision](https://platform.claude.com/docs/en/build-with-claude/vision) |

### 2.7 Mistral (direct API)

| Criterion | Status | Finding | Source |
| --- | --- | --- | --- |
| 1. Retention | Unclear, needs vendor confirmation | Default window not published on pages found; ZDR available on request, with conflicting accounts of eligibility. A third-party claim of 30 days was not confirmed. | [Zero data retention](https://docs.mistral.ai/admin/monitor-comply/zero-data-retention.md) (via search summary) |
| 2. US processing | Unclear, needs vendor confirmation | EU is the default; a US endpoint is opt-in for supported models. | search summary of Mistral docs |
| 3. DPA | Unclear | Standard DPA reported by a secondary source only. | same |
| 4. No training | Met on a search summary | Mistral's inference page reportedly says API data is not used for training. | [Mistral cloud inference](https://mistral.ai/cloud/inference/) |
| 5. Deletion route | Unclear | Not found. | n/a |
| 6. Price | Unclear | Pricing page lists only Mistral Large ($0.5 input / $1.5 output per 1M tokens); Voxtral per-minute rates not shown. | [Mistral pricing](https://mistral.ai/pricing) |
| Native video / audio | Audio yes (Voxtral Small); video not listed | | [Models overview](https://docs.mistral.ai/getting-started/models/models_overview/) |

## 3. Published prices and a worked example

### 3.1 Published prices (per 1M tokens unless stated)

| Provider / model | Published price | Source |
| --- | --- | --- |
| Gemini 3.1 Flash-Lite (paid, standard) | Input $0.25 text/image/video, $0.50 audio; output $1.50; batch half | Gemini pricing |
| Gemini 3 Flash Preview | Input $0.50 text/image/video, $1.00 audio; output $3.00; batch half | same |
| Gemini 2.5 Flash-Lite | Input $0.10 text/image/video, $0.30 audio; output $0.40 | same |
| Gemini 2.5 Flash (deprecated) | Input $0.30 / $1.00 audio; output $2.50 | same |
| OpenAI gpt-audio-mini | Audio input $10.00; text input $0.60; audio output $20.00; text output $2.40 | OpenAI pricing |
| OpenAI gpt-audio | Audio input $32.00; text input $2.50; output text $10.00, audio $64.00 | same |
| OpenAI gpt-4o-mini-transcribe | $0.003 per minute (estimated, per page) | same |
| OpenAI gpt-4o-transcribe | $0.006 per minute (estimated) | same |
| OpenAI gpt-5-mini / gpt-5 | $0.25 / $2.00 and $1.25 / $10.00 input / output (no image or audio split shown) | same |
| Claude Haiku 5.5 (up to 100k-token prompts) | $0.10 input / $0.50 output | Anthropic pricing |
| Claude Sonnet 5.5 | $2 input / $10 output | same |
| Claude, US-only inference | 1.1x all token prices | same |
| Mistral Large | $0.5 input / $1.5 output | Mistral pricing |
| Amazon Nova, Vertex Gemini, Azure | Not confirmed (pages gave no tables) | n/a |

### 3.2 Worked example: one 60-second video with audio

Assumptions (mine, not Fixora's; not a budget): 60 s clip; prompt of 1,000 text tokens; 1,500 output tokens; standard (not batch) pricing; Gemini video counted at the video guide's default, 66 tokens per frame at 1 frame per second (3,960 tokens) plus audio at 32 tokens per second (1,920 tokens). The pricing page elsewhere says 25 audio tokens per second, so audio cost could be about 22% lower. No retries, caching, or multiple passes.

| Provider / model | Calculation | Approx. cost for the clip |
| --- | --- | --- |
| Gemini 3.1 Flash-Lite | video 3,960 x $0.25 = $0.00099; audio 1,920 x $0.50 = $0.00096; text 1,000 x $0.25 = $0.00025; output 1,500 x $1.50 = $0.00225 | about $0.0045 |
| Gemini 3 Flash Preview | $0.00198 + $0.00192 + $0.00050 + $0.00450 | about $0.0089 |
| OpenAI (video not documented on pages read) | Audio only through gpt-4o-mini-transcribe: 1 min x $0.003 = $0.003. Frames as images, and the reasoning pass, cannot be priced because image token counts were not on the page read. | audio part about $0.003; total not computable |
| Claude Haiku 5.5 | Text part only: 1,000 x $0.10 + 1,500 x $0.50 = $0.00085. Audio and video are not documented, and image token counts per frame were not extracted. | text part about $0.00085; total not computable |
| Amazon Nova, Mistral Voxtral, Vertex, Azure | Prices not confirmed | not computable |

Figures are per clip; monthly volume, retries and review passes are Fixora's to supply for OD-W2-12, and are not assumed here.

## 4. Questions to put to vendors

1. Will you sign, in writing, a term that safety and abuse retention of our inputs and outputs is at most 30 days, covers any flagged content, and that content is never used for training? Does a flagged-content clause (for example up to 2 years at one vendor) apply to us?
2. Can retention on image, audio and video inputs be capped at 30 days or set to zero? Is approval or a minimum spend needed? Do human reviewers see flagged media, and where are they located?
3. Can processing be pinned to the US (not just storage), including for audio and video, with no fallback to other regions? Are there any endpoints, features, or preview models that sit outside that?
4. How is the DPA executed for an API customer, and does it include the retention and no-training terms or only the generic ones?
5. How can we delete specific inputs, outputs and any retained abuse-detection copies on request, and within what time? Is there a delete API and a confirmation?
6. Do you take video and audio natively in one request? What are the length, size and per-second token limits, and what is billed for the audio track?
7. Are the model and its terms identical via your direct API and via your cloud-platform listings? If not, which differences (retention, residency, DPA, price) apply?
8. What is the notice period for changes to retention terms, model deprecations and price changes (several listed models are marked deprecated or preview)?
9. What is the price at US-only processing and at batch, including any regional premium?

## 5. What could not be confirmed

- Whether any provider will contractually accept FD-14 statement 7 (all vendors: unclear until a contract is read).
- Gemini API: abuse-log retention period; US processing guarantee (terms say none).
- Vertex AI: day count for abuse logs; US endpoint options; prices (page returned no tables); video/audio limits.
- OpenAI: how API customers execute the DPA; whether US processing and ZDR are granted without a sales agreement; native video input.
- Azure: abuse monitoring retention days (linked page not read); prices; model modalities.
- Bedrock: Nova prices and video/audio billing; Nova audio input; explicit no-training and DPA statements on pages read; US-only inference profiles.
- Anthropic: native audio and video input (none documented on the page read); DPA text (read via a summary of the terms); whether flagged-content retention can be capped at 30 days.
- Mistral: default retention, US-endpoint scope, DPA, deletion route, Voxtral and Small/Medium prices. Several Mistral items rest on search summaries, not on Mistral pages read directly.
- OpenAI trust pages and the OpenAI enterprise-privacy page returned errors (403) and were not read. Several vendor pages were summarised by an automated reader and may have truncated sections.
- Providers not researched: xAI, Cohere, Meta/Llama hosts, other regional vendors.
- Prices and terms change; everything here is as read on 2026-11-07.

## 6. Reminder

Nothing here is legal advice. Counsel should read the actual DPA and contract terms (including sub-processor, retention, flagged-content and deletion clauses) before any real customer media is sent (OD-W2-09).
