# ADR-0020: The transactional email provider is Resend

**Status:** Proposed (drafted 2026-11-28 by engineering to record the owner's answers of the same day, `docs/01-business/founder-decisions/founder-round-29.md`; the owner accepts it by merging the pull request that adds it, as ADR-0016 was accepted; the number is the next free one on `main` at drafting and is re-derived at merge if another record lands first)
**Date:** 2026-11-28
**Deciders:** Owner (the vendor, the monthly spend ceiling and the sending-domain plan, in a question round with the Wave 7 lead on 2026-11-28); engineering recorded the evidence and made no recommendation

## Context

Wave 7 builds in-app delivery plus email (OD-W7-03 option B, founder round 19, 2026-11-23). Email stays switched off until counsel answers on consent (OD-W7-12) and the owner picks a provider (OD-W7-15). FIX-ENG-006 builds the provider-neutral `EmailProvider` port (Initial Deployment Specification section 43) and a test double that never delivers; the real adapter waits for the pick, which this record states. The lead adopted the nine OD-W7-15 criteria on 2026-11-23 (`docs/execution/wave-7/founder-decisions-needed.md`, OD-W7-15).

Engineering prepared an evidence table with no recommendation and no ranking: `docs/01-business/founder-decisions/email-provider-evidence-2026-11.md` (pull request #487, not yet on `main` when this record was drafted). It compares Postmark, Amazon SES, Twilio SendGrid, Mailgun (Sinch) and Resend from each vendor's own public pages, read on 2026-11-28. The table records that no provider meets every criterion on its public pages, and that a published statement is not the same as a signed contract term. The table was prepared by a Claude model (Anthropic); Anthropic appears in Resend's published sub-processor list, which is disclosed here as it is in the table.

What the table records for Resend, criterion by criterion (OD-W7-15 wording, verdict as the table states it):

| # | Criterion (OD-W7-15) | Verdict | What the table records |
| --- | --- | --- | --- |
| 1 | US data processing and a data processing agreement | MEETS | DPA binding on entering the agreement, executed copy in the dashboard; primary processing in the United States; account data, email metadata, logs and API records stored in the United States; 22 sub-processors, all listed as USA; 14 days' notice of changes. |
| 2 | No use of message content or recipient data for the vendor's own marketing or training | PARTIAL | Content licence limited to providing the Service; no sale of personal information; Resend may process "Company Usage Data" as a controller to provide, optimise and maintain the Services; no statement on ML training found; two "AI services" sub-processors (Anthropic, TypeSafe AI) listed without saying what they process. |
| 3 | Signed delivery-status webhooks with a provider event id | PARTIAL | Signed through Svix with a per-endpoint secret (`svix-id`, `svix-timestamp`, `svix-signature`) over the raw body; the email event payload (`type`, `created_at`, `data.email_id`) has no event id of its own; that retries reuse the same `svix-id` is stated for inbox events only, not for email events. |
| 4 | Bounce and complaint handling and a suppression API | MEETS | Automatic suppression (origins `bounce`, `complaint`, `manual`); list, get, add, remove and batch API; `suppression.added` and `suppression.removed` webhooks; not every inbox provider returns a `complained` event. |
| 5 | An idempotency or deduplication key on send | MEETS | `Idempotency-Key` header on `/emails` and `/emails/batch`, 1 to 256 characters, kept 24 hours; same key and payload sends nothing again; same key with a different payload returns 409. |
| 6 | Sending from a domain Fixora controls on its Cloudflare account, without changing the apex domain's existing mail setup | PARTIAL | Sending from subdomains recommended; MX and SPF TXT named `send` and DKIM TXT `resend._domainkey`, all DNS only; that they sit under a verified subdomain is an inference, not stated; DMARC optional with no record detail. |
| 7 | Deletion of logs on request and a stated log retention | PARTIAL | Data retention 30 days on Free, Pro and Scale; customer data deleted within 90 days of account termination; deletion requests routed to support (stated for personal information generally, not for message logs); no per-message deletion route found. |
| 8 | Cost at pilot volume (published tiers; ceiling is the owner's) | MEETS | Free: $0 a month, 3,000 emails a month, 100 a day. Pro: $20 a month for 50,000 emails, overage $0.90 per 1,000. |
| 9 | Test mode that never delivers to real addresses | PARTIAL | Simulator addresses (`delivered@`, `bounced@`, `complained@`, `suppressed@resend.dev`) count against the quota; no sandbox key or account mode blocks real recipients. |

So Resend MEETS criteria 1, 4, 5 and 8 and is PARTIAL on criteria 2, 3, 6, 7 and 9, as the table records it. The weight of each PARTIAL was the owner's call (evidence table section 7).

## Decision

1. **Provider.** Fixora's transactional email provider is **Resend**, chosen by the owner on 2026-11-28 (OD-W7-15). It sits behind the platform adapter boundary (Constitution section 14): Resend's API, and its SDK if the adapter uses one, appear only in the email adapter that implements the `EmailProvider` port; no domain code imports it; Resend's identifiers are integration metadata; its webhook payloads are normalised before they affect a domain; its secrets stay in runtime configuration. Replacing the provider later is a new adapter, not an architecture change.
2. **Spend ceiling.** Email delivery costs **up to $20 a month**, as the owner decided. Sending stops, and a person is told, before the ceiling or the free tier's limits would be exceeded (see Spend below).
3. **Sending domain.** Fixora sends from **a separate Fixora domain**, registered by the owner and placed on the Cloudflare account owned by solutions@plaidware.com (the account rule for all Fixora hosting). The plaidware.com apex and its Google Workspace (Gmail) mail stay untouched, and Cloudflare Email Routing is never enabled on that apex. The domain name is not chosen yet; registering it is an owner action.

## Consequences and mitigations (engineering)

None of these sets a value; each is a rule the FIX-ENG-006 plan must carry and prove.

- **Webhook dedupe (criterion 3 PARTIAL).** The email event payload carries no event id of its own. The adapter's `WebhookVerifier` for `platform/webhooks` (FIX-API-005) verifies the Svix signature over the raw body and returns the provider's event identifier (`svix-id`) for FIX-API-005's dedupe, which requires 1 to 255 visible ASCII characters; the plan confirms `svix-id` fits. Because retry stability of `svix-id` is not stated for email events, the consumer that records a delivery fact is also idempotent on the provider's message identifier (`data.email_id`), the event type and Fixora's delivery attempt record: an attempt's outcome is written once (Engagement section 17), so a second copy of the same fact changes nothing. **The FIX-ENG-006 plan must prove duplicate webhooks are harmless**, both with the same `svix-id` and with a different `svix-id` for the same message and event type.
- **Send idempotency (criterion 5 MEETS).** The table records that Resend supports an `Idempotency-Key` header, kept 24 hours. The adapter sends a key derived from Fixora's own delivery attempt record on every send. Because the provider keeps keys for 24 hours only, Fixora's attempt record and idempotent consumer remain the guard: a retry is made from the attempt record, never blind, and a timeout or lost answer is never recorded as delivered (Engagement section 17).
- **No true test mode (criterion 9 PARTIAL).** The same key that sends to a simulator address can send to any address. Therefore: tests and CI use the `EmailProvider` test double only; any call to the real provider from a test environment goes only to Resend's simulator addresses, enforced by the adapter's configuration, not by the vendor; and **no deployed environment sends to a real address before counsel's OD-W7-12 answer**: the email channel stays switched off, and the adapter is merged with the provider set to none in every environment.
- **Log deletion through support (criterion 7 PARTIAL).** The table found no per-message deletion route; deletion requests go to Resend support, retention is stated as 30 days, and customer data is deleted within 90 days of account termination. The OD-W7-14 placeholder stands meanwhile: no external provider holds real users' data. A per-recipient deletion route is a vendor question below.
- **AI sub-processors (criterion 2 PARTIAL).** Resend lists two "AI services" sub-processors without saying what they process, and the table found no statement on ML training. A vendor question is recorded below; it must be answered before any real recipient's data is sent.
- **Sending domain records (criterion 6 PARTIAL).** The vendor's DKIM, SPF and MX records go on the separate Fixora domain's own names in its Cloudflare zone, as DNS-only records. Any DMARC record is set on that domain only; nothing is added to or changed on the plaidware.com apex. The exact records for a verified subdomain were not confirmed (evidence table section 9) and are read from the Resend dashboard when the owner adds the domain.
- **Other gates are unchanged.** Switching email on for real people still needs counsel's answers (OD-W7-12, OD-W7-13), a built verifier for contact addresses (OD-ID-008-01, the ADR-0014 amendment proposed 2026-11-27), the retention decision (OD-W7-14) and the owner's go.

## Spend

- The ceiling is **up to $20 a month**, as the owner decided; it is shown on the progress report beside the Railway and AI budgets. The table records Resend's free tier (3,000 emails a month, 100 a day) and its first paid tier (Pro, $20 a month for 50,000 emails, overage $0.90 per 1,000). Under a $20 ceiling an overage charge on Pro would exceed it, so overage is never allowed to accrue.
- **Guard.** Sending stops, and a person is told, when the next send would exceed the ceiling or the free tier's limits. The evidence table does not record whether Resend offers a usage read through its API. If it does, the FIX-ENG-006 plan builds the guard on it; if it does not, the ceiling is a monitored budget on the progress report, as the Railway budget is, and the adapter counts its own sends against the tier's published limits.
- Moving from the free tier to a paid tier is the owner's action, inside the ceiling.

## Owner actions (not done by any agent)

1. Choose and register the separate Fixora domain, and add it to the Cloudflare account owned by solutions@plaidware.com.
2. Create the Resend account, add the domain there and place the DNS records it lists (DNS only) in that domain's zone.
3. Create a Resend API key and a webhook signing secret, and seal them as Railway values on the deployables that need them, at the lead's cue.

No agent creates the account, reads or enters a secret, registers the domain or changes DNS.

## What stays unchanged

- Email stays switched off until counsel answers OD-W7-12; no deployed environment sends to a real address meanwhile.
- No text messages and no phone push (OD-W7-03 option B; OD-W7-16 and OD-W7-17 deferred).
- The `EmailProvider` port and its test double are provider-neutral; nothing outside the adapter names Resend.

## Vendor questions (to put to Resend before real recipients' data is sent)

From the evidence table, section 8, plus the points this record depends on:

1. Is message content, recipient data or event data processed or stored only in the US, and can that be a contract term?
2. Is any message content or recipient data used to train any model, including spam or abuse models, and can that be excluded in writing? What do the two listed AI sub-processors process?
3. Is `svix-id` unique and stable across retries for email events, not only inbox events?
4. What retention applies to message content, metadata and event logs by default, can it be shortened, and how is deletion of one recipient's data requested?
5. Is there any minimum term, verification step or review before sending to real addresses?
6. Is the account's current usage readable through the API, for the spend guard?

## Alternatives considered

From the evidence table's summary matrix and section 6:

- **Postmark.** Webhooks DOES NOT MEET (no signature: basic-auth credentials in the URL plus an IP allowlist) and send idempotency NOT FOUND; true sandbox test mode MEETS.
- **Amazon SES.** Send idempotency DOES NOT MEET; webhooks MEET but through Amazon SNS, an extra AWS service whose price was not read; account sandbox test mode MEETS.
- **Twilio SendGrid.** No-training DOES NOT MEET and send idempotency DOES NOT MEET; cost PARTIAL (included volume of the first paid tier not stated).
- **Mailgun (Sinch).** Send idempotency DOES NOT MEET; webhooks PARTIAL (the body is not signed and the event id field was not confirmed).
