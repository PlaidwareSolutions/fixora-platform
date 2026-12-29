# FIX-HO-020 - Homeowner event catalogue

**What this is:** every event the homeowner app (`apps/homeowner`) may report, with its kind, the optional fields it may carry, what it means and what it does not carry. It is the human copy of the catalog in `apps/homeowner/src/lib/telemetry/events.ts`; `telemetry-scan.test.ts` (T-TS-6) fails when the two differ in a name, a kind or a field. Plan: `docs/implementation/FIX-HO-020-plan.md`. Binding decision: OD-W7-21 option A (lead-adopted 2026-11-23): non-personal operational events only, emitted to the observability abstraction (FIX-OBS-002), no vendor.

**Where events go.** Through the one reporter (`apps/homeowner/src/lib/reporting.ts`): the browser console in Development, nothing anywhere else (the sink is `silentSink` until a vendor is chosen, OD-HO-001-05; no retention period is set, OD-W7-21 placeholder). These are client analytics, not canonical events: server events decide booking, approval, sign-off and payment truth (Homeowner App Specification section 15).

## Fields every event carries

| Field | Value | Set by |
| --- | --- | --- |
| `kind` | `funnel` or `error` (the catalog's kind for the name) | the call site, checked |
| `name` | a catalog name | the call site, checked |
| `route` | the page TEMPLATE (`/service/[requestId]/scope-change`), never the address bar; `unmatched` for a path of no page | the reporter (`telemetry/route-template.ts`) |
| `app` | `homeowner` (CES section 28 `client_app`) | the app's stamp only |
| `version` | the client version sent on every API request (`SERVICE_VERSION`; `unknown` outside its grammar) (CES section 28 `client_version`) | the app's stamp only |
| `sessionId` | a random UUID made for this page load, held in memory only (CES section 28 `session_id`; OD-W7-21 A "session"). Never the sign-in session, a token or the provider subject; never stored; never sent to the API | the app's stamp only |

## Optional fields (only those an event's row lists)

| Field | Value |
| --- | --- |
| `state` | one value of the closed state vocabulary (`telemetry/vocabulary.ts`: client and view states, upload failure reasons, the analysis step enum, result kinds, booking outcomes, provenance drift tokens, zone outcomes, kept kinds) |
| `code` | one value of the closed code vocabulary (install and update codes, kept-read codes, runtime error codes, the switch, the API failure KIND `api`, `network`, `timeout`, `malformed`). Never a server error code |
| `correlationId` | a UUID: the correlation id of the read or command the event describes (CES section 28 `correlation_id`), the same id the API received in `x-correlation-id`, echoed and logged |
| `operation` | an operation id of the generated API contract (`api_failed` only) |

## What no event carries

An address, ZIP code or any location; a market, region or community id or name (FIX-HO-020 removed the market id the FIX-HO-002 and FIX-HO-003 events carried, plan D-9); any words a person typed or Fixora stored (intake answers, a statement of a problem, feedback answers, scope or finding text, notice text, names); any id of a person, household, property, case, request, work order, change, review, equipment item or upload; an email, phone number, credential, token, sign-in session, provider subject, idempotency key or signed link; an error message, stack or cause; a server error code; a price or amount; a time or duration (no performance timing: Homeowner App Specification section 18). Any other field, any value outside its check, or an optional field outside the event's row drops the whole report (`telemetry-fields.test.ts`).

## The events

Kind: `funnel` (a step of a journey) or `error` (a failure the app observed). Optional fields: beyond the six above.

| Event | Kind | Optional fields | Means | Does not carry |
| --- | --- | --- | --- | --- |
| `sign_in_started` | funnel | - | the sign-in ceremony began | the email address, code, password, provider, subject, token or session |
| `sign_in_completed` | funnel | - | the sign-in ceremony ended signed in | the email address, code, password, provider, subject, token or session |
| `sign_in_failed` | error | `state` | the sign-in ceremony failed | the email address, code, password, provider, subject, token or session |
| `sign_up_started` | funnel | - | a sign-up began | the email address or any code |
| `verification_sent` | funnel | - | Fixora sent a verification code | the email address or the code |
| `email_verification_completed` | funnel | - | Fixora verified the account | the email address or the code |
| `reset_requested` | funnel | - | a password reset was requested | the email address, the reset token or the password |
| `reset_completed` | funnel | - | Fixora completed a password reset | the email address, the reset token or the password |
| `passkey_registered` | funnel | - | Fixora registered a passkey | the credential id, its name or the authenticator |
| `passkey_removed` | funnel | - | Fixora removed a passkey | the credential id, its name or the authenticator |
| `terms_accepted_viewed` | funnel | - | Fixora recorded the terms acceptance | the terms version or text |
| `household_created_viewed` | funnel | `correlationId` | Fixora created the household | the household id or name; only the id of the command Fixora answered |
| `property_onboarding_started` | funnel | - | the property onboarding began | the address, ZIP or property id |
| `zone_check_completed` | funnel | `state` | the service-area check answered | the ZIP, the address, the market or region id or name |
| `property_created_viewed` | funnel | `correlationId` | Fixora created the property | the address, the property id or the market id (removed by FIX-HO-020); only the id of the command Fixora answered |
| `equipment_step_completed` | funnel | - | the equipment step ended with equipment added | the equipment kind, make, model or serial |
| `equipment_step_skipped` | funnel | - | the equipment step ended with nothing added | the equipment kind, make, model or serial |
| `waitlist_offer_viewed` | funnel | - | the waitlist was offered (out of area) | the ZIP, the address or the market id (removed by FIX-HO-020) |
| `waitlist_joined_viewed` | funnel | - | Fixora recorded the waitlist entry | the ZIP, the address or the market id (removed by FIX-HO-020) |
| `property_dashboard_viewed` | funnel | - | the property dashboard loaded | the property id, address or market id (removed by FIX-HO-020) |
| `equipment_list_viewed` | funnel | - | the equipment list loaded | the property or equipment ids or any equipment detail |
| `fact_provenance_viewed` | funnel | - | a fact's provenance was opened | the fact, its value, source or id |
| `provenance_unknown` | error | `state` | a fact carried a provenance value the app does not know | the fact, its value or id (only the closed drift token) |
| `diagnostic_started` | funnel | `correlationId` | Fixora created a diagnostic case | the case id or the issue chosen; only the id of the command Fixora answered |
| `diagnostic_question_answered` | funnel | - | Fixora saved an intake answer | the question key or the answer |
| `diagnostic_safety_shown` | funnel | `state` | the safety outcome was shown | the answers or the notice words (only `allow`, `review` or `deny`) |
| `capture_consent_granted` | funnel | `state` | Fixora recorded a media consent | the consent text or version |
| `capture_permission_denied` | funnel | `state` | the browser refused the camera or microphone | any device detail |
| `upload_started` | funnel | - | an upload began | the file name, size, type, upload link, storage key or case id |
| `upload_retried` | funnel | - | an upload was tried again | the file name, size, type, upload link, storage key or case id |
| `upload_confirmed` | funnel | - | Fixora confirmed an upload | the file name, size, type, upload link, storage key or case id |
| `upload_failed` | funnel | `state` | an upload did not complete (media failure) | the file name, size, type, upload link, storage key or case id |
| `capture_submitted` | funnel | `correlationId` | Fixora accepted the case for analysis | the case id or any answer; only the id of the command Fixora answered |
| `diagnostic_status_viewed` | funnel | `state` | the analysis step was shown | the case id, the wording or a time (only the closed step) |
| `diagnostic_status_recovered` | funnel | `state` | the status read recovered after a failure | the case id, the wording or a time (only the closed step) |
| `diagnostic_result_viewed` | funnel | `state` | the result screen was shown | the case id, the result wording, a code or a time |
| `diagnostic_result_safety_shown` | funnel | `state` | the safety text of the result was shown | the case id, the result wording, a code or a time |
| `diagnostic_result_next_step` | funnel | `state` | a next step was chosen on the result | the case id, the result wording, a code or a time |
| `booking_offer_viewed` | funnel | `state` | the booking offer was shown | the windows, the trade, the request id |
| `booking_request_sent` | funnel | `state`, `correlationId` | Fixora created the service request | the request id, the window or the trade; only the id of the command Fixora answered |
| `booking_outcome_viewed` | funnel | `state` | the request's outcome was shown | the request id or the appointment id or time |
| `appointment_rescheduled` | funnel | `correlationId` | Fixora recorded a reschedule | the appointment or request id, the old or new window; only the id of the command Fixora answered |
| `appointment_cancelled` | funnel | `correlationId` | Fixora recorded a cancellation | the appointment or request id, the window, any reason; only the id of the command Fixora answered |
| `request_cancelled` | funnel | `correlationId` | Fixora cancelled a whole request (added by G-FUL-002-1 step 1b) | the request id, any reason; only the id of the command Fixora answered |
| `scope_change_viewed` | funnel | - | the scope-change page showed a change waiting | the change, scope version, work-order or request id; the scope words; any price |
| `scope_change_approved` | funnel | `correlationId` | Fixora recorded the approval of a change | the change or work-order id, the scope words, any price; only the id of the command Fixora answered |
| `scope_change_rejected` | funnel | `correlationId` | Fixora recorded that a change was declined | the change or work-order id, the scope words, any price; only the id of the command Fixora answered |
| `service_signed_off` | funnel | `correlationId` | Fixora recorded the homeowner's sign-off | the statement, the work-order id or version; only the id of the command Fixora answered |
| `review_submitted` | funnel | `correlationId` | Fixora recorded the feedback answers | any answer to the five questions, the review id or version; only the id of the command Fixora answered |
| `payment_ui_opened` | funnel | - | the payment page showed the payment of a work order (added by FIX-HO-013, D-13) | any amount, price or currency; the payment state or any outcome (authorized, declined, charged, refunded); any payment, work-order or request id; any provider reference, token, return parameter or card detail |
| `service_history_viewed` | funnel | `state` | the service history loaded | any property, request or work-order id, trade, date or text (only `entries` or `empty`) |
| `pwa_install_prompt_shown` | funnel | `code` | the install offer was shown | a build id, a version beyond the stamped `version`, or any person detail (closed codes only) |
| `pwa_install_prompt_accepted` | funnel | - | the person accepted the browser install prompt | a build id, a version beyond the stamped `version`, or any person detail (closed codes only) |
| `pwa_install_prompt_dismissed` | funnel | `code` | the install offer or prompt was dismissed | a build id, a version beyond the stamped `version`, or any person detail (closed codes only) |
| `pwa_install_prompt_failed` | error | `code` | the browser install prompt failed | a build id, a version beyond the stamped `version`, or any person detail (closed codes only) |
| `pwa_update_available` | funnel | - | a new build is ready | a build id, a version beyond the stamped `version`, or any person detail (closed codes only) |
| `pwa_update_applied` | funnel | `code` | the person applied a new build | a build id, a version beyond the stamped `version`, or any person detail (closed codes only) |
| `pwa_registration_failed` | error | `code` | the service worker did not register | a build id, a version beyond the stamped `version`, or any person detail (closed codes only) |
| `pwa_update_failed` | error | `code` | an update check or takeover failed | a build id, a version beyond the stamped `version`, or any person detail (closed codes only) |
| `local_state_rejected` | error | `code` | device state of another build was rejected | the stored value (closed codes only) |
| `network_offline` | funnel | - | the browser reported the device offline | any id, address or time |
| `network_online` | funnel | - | the browser reported the device online | any id, address or time |
| `kept_read_shown` | funnel | `state`, `code` | a kept read was shown | the kept text, the property id, the address or a time (closed values only) |
| `kept_read_rejected` | error | `code` | a kept record was refused | the kept text, the property id, the address or a time (closed values only) |
| `kept_read_clear_failed` | error | `code` | the browser refused to clear the kept reads | the kept text, the property id, the address or a time (closed values only) |
| `load_failed` | error | `state`, `correlationId` | a screen's server read failed | the server message, code or body; the record id the read was for |
| `api_failed` | error | `operation`, `code`, `state`, `correlationId` | an API call failed (not an abort) | the server's error code or message, the request body, any path parameter, or any header other than the correlation id |
| `runtime_error` | error | `code` | an uncaught error or unhandled rejection in the page | the message, stack, file, line or column |
| `feature_flag_exposed` | funnel | `code` | the page loaded with the service worker switch on or off | any person or device detail |

## Homeowner App Specification section 15, mapped

| Section 15 example | Event(s) here |
| --- | --- |
| `diagnosis_started` | `diagnostic_started` (FIX-HO-004 name, kept) |
| `intake_completed` | `diagnostic_safety_shown` (the server's safety check of the finished intake answered; FIX-HO-004) |
| `media_capture_started/completed` | `upload_started`, `upload_confirmed` (FIX-HO-005) |
| `upload_failed/recovered` | `upload_failed` (state: the closed reason), `upload_retried` (FIX-HO-005) |
| `diagnosis_result_viewed` | `diagnostic_result_viewed` (FIX-HO-007) |
| `service_request_started/completed` | `booking_offer_viewed`, `booking_request_sent` (FIX-HO-008) |
| `scope_change_viewed/approved/rejected` | `scope_change_viewed`, `scope_change_approved`, `scope_change_rejected` (added by FIX-HO-020) |
| `payment_ui_opened` | `payment_ui_opened` (added by FIX-HO-013, D-13: no field, never a payment outcome; T-TS-3 holds it the one payment event) |
| `service_signed_off` | `service_signed_off` (added by FIX-HO-020) |
| `review_submitted` | `review_submitted` (added by FIX-HO-020; FIX-HO-014 Part 4's feedback) |
| `pwa_install_prompt_shown/accepted` | `pwa_install_prompt_shown`, `pwa_install_prompt_accepted` (FIX-HO-018) |

The FIX-HO-004 to FIX-HO-008 names were defined and documented by their requirements; FIX-HO-020 keeps them (renaming would break their records and tests) and maps them here.

## Homeowner App Specification section 20, mapped

| Section 20 item | Where |
| --- | --- |
| App/build version | the `version` stamp |
| Route/screen | `route` (template) |
| Runtime errors | `runtime_error` |
| API failures | `api_failed`, `load_failed` |
| Correlation IDs | `correlationId` on `api_failed`, `load_failed`, the five events of a thing Fixora created (household, property, diagnostic case, case sent for analysis, service request), a reschedule or cancellation, and the four server-confirmed service events |
| Network state where relevant | `network_offline`, `network_online` (FIX-HO-019) |
| Media failures | `upload_failed` |
| Permission failures | `capture_permission_denied` |
| Critical workflow abandonment | **not built** (plan G-HO-020-2): no event is better than a misleading one |
| Feature-flag exposure | `feature_flag_exposed` (the service worker switch, the app's one flag) |
