# Founder Round 29: Resend for Email, a $20 Monthly Ceiling and a Separate Fixora Sending Domain

| Record | |
| --- | --- |
| Date | 2026-11-28 (US Central) |
| Decided by | The owner (question round with the Wave 7 lead, held in chat; three answers) |
| Related | OD-W7-15 in `docs/execution/wave-7/founder-decisions-needed.md`; the email provider evidence table `docs/01-business/founder-decisions/email-provider-evidence-2026-11.md` (on PR #487, not yet on `main`); `docs/adr/ADR-0020-email-provider.md` (Proposed); OD-W7-03 option B (founder round 19); ADR-0016 (the AI provider precedent); the Fixora Cloudflare account rule (solutions@plaidware.com) |

The owner answered the email provider round in chat on 2026-11-28, after rounds 27 and 28 the same day, so this is round 29 (the next number after the highest present in this folder). The owner read the evidence table, which makes no recommendation and no ranking. Each answer below is the owner's; ADR-0020 records them as a proposed decision the owner accepts by merging.

## The owner's answers

- **OD-W7-15, the email provider for FIX-ENG-006: Resend.** The table records Resend as MEETS on criteria 1 (US processing and DPA), 4 (bounce, complaint, suppression), 5 (idempotency key on send) and 8 (cost), and PARTIAL on criteria 2 (no marketing or training use), 3 (signed webhooks with an event id), 6 (sending domain on Cloudflare), 7 (log deletion and retention) and 9 (test mode). ADR-0020 states the mitigation for each PARTIAL.
- **The monthly spend ceiling for email delivery: up to $20 a month.** Monitored on the progress report beside the Railway and AI budgets; sending stops, and a person is told, before the ceiling or the free tier's limits would be exceeded.
- **The sending domain: a separate Fixora domain**, registered by the owner and placed on the Cloudflare account owned by solutions@plaidware.com. The plaidware.com apex and its Gmail mail stay untouched, and Cloudflare Email Routing is never enabled on that apex.

## Not decided here

- **The domain name.** Not chosen yet; choosing and registering it is an owner action.
- **The vendor questions** recorded in ADR-0020 (US-only processing as a contract term, model training and what the two listed AI sub-processors process, retry stability of `svix-id` for email events, retention and per-recipient deletion, any review before sending to real addresses, a usage read for the spend guard). They are answered by Resend, not by this round.
- **Counsel.** OD-W7-12 and OD-W7-13 (consent and content) and the retention decision OD-W7-14 stay open with their placeholders. Email stays switched off for real people until counsel answers.
- Carried, not reopened here: the product domain (OD-DEP-004-01; OD-W11-04 on PR #475), the contact-address verifier build (OD-ID-008-01, ADR-0014 amendment proposed), and every other vendor pick in its own round.

## Owner actions (no agent does these)

1. Choose, register and add the separate Fixora domain to the Cloudflare account.
2. Create the Resend account and add the domain there.
3. Create the API key and the webhook signing secret and seal them as Railway values at the lead's cue. No agent reads or enters a secret.

## What follows (engineering, no further decision)

1. The `needs-owner` pull request proposing ADR-0020, which the owner accepts by merging.
2. The evidence table on PR #487 merges as the record the ADR cites.
3. Once ADR-0020 is accepted, FIX-ENG-006 may be planned: the `EmailProvider` port, its test double and the Resend adapter, merged with the provider set to none in every environment, with the webhook dedupe, send idempotency, test-address and spend-guard rules of ADR-0020.

## What this round does not settle

No account, domain, key or DNS record is created by this round. It does not switch email on, approve any wording for real people, answer any counsel question, or authorise spend above $20 a month.
