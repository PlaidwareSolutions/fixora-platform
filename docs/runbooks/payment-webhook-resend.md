# Resending a payment webhook from Stripe

**Owner:** platform with commerce (G-COM-006-2; ADR-0021 SC-9). **Implementation record:** `docs/implementation/FIX-COM-006-plan.md`, P2-8.

No environment uses Stripe yet (`PAYMENT_PROVIDER=unselected`). This applies from the day one does.

## The rule

| Way to resend | Reaches back | Use it? |
| --- | --- | --- |
| Stripe's own retries | up to 3 days | Automatic |
| The Dashboard's resend | 15 days | Yes |
| The command line's resend | 30 days | **No** |

Fixora keeps the marker that recognises a repeated payment webhook for 30 days (FD-14 statement 8). That is allowed only while every resend in use reaches back less than 30 days, and the command line's does not.

## The endpoint's API version

The payment webhook endpoint is created with exactly the API version `2026-11-18.endive` (`STRIPE_WEBHOOK_API_VERSION` in `platform/payments-stripe`). The verifier refuses every event of another version, so no payment report arrives through an endpoint with another one.

The version is fixed when the endpoint is created and does not follow the account's default. When the Dashboard's form no longer offers it, create the endpoint through Stripe's API with that `api_version`. A new version is a code change first (ADR-0021 SC-6), then a new endpoint.

## If an old event is resent anyway

Commerce keeps its own record of every payment event it recorded, by Stripe's event id, and never deletes it. A resent event that is already there moves no money and changes no state; the answer is still 202.

## An event Fixora could not read

Staff see it on the payments page: "The provider sent reports that Fixora could not read", with the event's number, type and account, and the company if Fixora holds that account; if not, the account's name in the Dashboard shows which company it is. Every such event is kept there, also when hundreds come: the page shows some and says of how many, and "Show every report" lists all of them. Look each one up in the Dashboard. When Fixora's code has learned to read it, resend it from the Dashboard within 15 days: it is then taken like any other event. Resending it before that changes nothing.

An event that a defect of Fixora's own code stopped is not in that list. It is refused with an error, Stripe sends it again for up to 3 days, and it is taken once the code is repaired or rolled back.

## Adding an event type to the endpoint

Subscribe the endpoint to a new type only after **every** API process runs the code that reads it. A process with the older code answers 2xx and hands the event to a person as one it cannot read; Stripe does not send it again by itself, so somebody must then resend it from the Dashboard within 15 days.

## An event Fixora never recorded

An event Fixora never recorded is new to it, however old, and is applied like any other. To find out what happened to a payment whose event is more than 15 days old, use the payment's reconciliation item and the status read, not a resend.
