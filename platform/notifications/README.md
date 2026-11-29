# @fixora/platform-notifications

The notification provider capability of the Fixora platform, created by **FIX-ENG-006** (plan
`docs/implementation/FIX-ENG-006-plan.md`; ADR-0020; Initial Deployment Specification section 43).
Server-only. No vendor SDK: the one adapter speaks plain HTTP through an injected `fetch`.

| Entry                                    | What it holds                                                                                                                                                                |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@fixora/platform-notifications`         | The vendor-neutral `EmailProvider` port (`send(message, context)`), `readEmailSendReceipt`, and `readEmailDeliveryFact` (the normalised delivery fact of a verified webhook) |
| `@fixora/platform-notifications/resend`  | The Resend sender, its Svix-signed delivery-webhook verifier and the `emailProvider` configuration section (`EMAIL_PROVIDER_*`)                                              |
| `@fixora/platform-notifications/testing` | `createTestEmailProvider`: never delivers, keeps what it was given in memory. Test files only; no deployable composes it                                                     |

## Rules

- `EMAIL_PROVIDER` defaults to `none`: no channel and no webhook route. `resend` is refused at start
  until Engagement's switch-on record (`EMAIL_SWITCH_ON`) exists, which needs counsel's OD-W7-12 and
  OD-W7-13 answers.
- Outside production the sender refuses every recipient but the vendor's four simulator addresses,
  before any call.
- A timeout, a lost connection, a `5xx` and an unreadable `200` are unknown outcomes, never a send.
- The verifier checks the Svix signature over the raw body and the timestamp against the owner's
  tolerance (no default) and returns `svix-id` as the event id; the payload carries the message id,
  the kind and the provider's time only.
- No address, subject, body, key or provider answer is put in an error or a log line here.
- A source scan (`src/sources.test.ts`) holds that only `src/resend/` and the two composition
  modules name the vendor, that the package imports no third-party module, and that no production
  source names the test double.

## Commands

```text
pnpm --filter @fixora/platform-notifications test
pnpm --filter @fixora/platform-notifications typecheck
pnpm --filter @fixora/platform-notifications lint
```
