# A second request for the same problem names the open one: plan

**Date:** 2026-12-29. **Domain:** marketplace-fulfillment. **Tier:** HIGH (booking command and API contract). **Migration:** none.

## The problem

A homeowner sends a booking and the answer is lost. They go back, choose other times and send again. The body is different, so the client uses a new Idempotency-Key, and the server makes a second request. Two technicians can then be sent for one problem. A local test showed it: 201 and 201, both requests open.

The client keeps its key while the body stays the same. That cannot help when the times change, or after the page was reloaded, or on a second device. So the server holds the rule.

## The rule

1. `CreateServiceRequest` takes an optional `known_request_ids` (at most 50): the open requests for this case that the person was shown.
2. An own open request of the case that is not named refuses the booking: `FULFILLMENT_OPEN_REQUEST_EXISTS`, 409, nothing written, with the unnamed ids in `details.open_request_ids`.
3. No field means that nothing was shown, so an older client is refused as well. That is the safe default.
4. The check and the insert are under one advisory lock per case, inside the transaction of the command.
5. The same key with the same body is still answered with the first request, before this check.
6. Founder round 20, D-9 stays: there is no limit for each result. A person who knows of the open request can ask for another one.

A request is open unless it is `CANCELLED` or `UNFULFILLED`, or an assignment of it ended with `WORK_COMPLETED` (a request whose work is done stays `ASSIGNED` or `SCHEDULED`).

## The screen

"You already have a request for this problem", with each open request and its state. "Open it" comes first, "Ask for another one as well" second. "Choose other times" goes back to the form with the times still ticked; it does not count as asking for a second request, so the open one is shown again at the next send. The time shown is since when the request has been in its state; no read gives the household the times it asked for. When the state cannot be read, the request is still shown with its link.

The app sends `known_request_ids` only after such a refusal, so it also works with a server that does not know the field.

## Who else creates requests

The homeowner route is the only caller of the command; staff, companies, technicians, jobs and seed scripts do not create requests. The Staging runbook books several requests on one result, and now says which button to press.

## Not solved here

- Two members of one household can still each book the same problem: G-HO-BOOKING-1 in the wave 7 decision list.
- Requests that are already double stay as they are; the household can cancel one.
