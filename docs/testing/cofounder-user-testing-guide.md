# Fixora: Co-founder User Testing Guide (all personas)

**Audience:** a co-founder testing the application by hand. No engineering background needed.
**Written:** 2026-11-28, against `main` as merged on that date. Test cases are written from the screens and runbooks in the repository, not from the product vision. If a screen differs from what is written here, record it in the Result column. It may be a bug, or this guide may be out of date.
**Scope:** everything a person can do in the five web apps today, grouped by persona. Anything the specification promises that is **not built** is listed in section 12, so you do not waste time looking for it.

---

## 1. Read this first

### 1.1 What is built, in one paragraph

A homeowner can sign up, add a home, describe a problem with photos and video, get a preliminary result written by a Fixora person, request a technician, and follow the visit (appointment, on the way, arrived, scope of work, scope change). A contractor company administrator manages the company, its technicians, credentials, insurance and service areas. A technician takes offers, sets a visit time, goes to the job, records findings, confirms scope and price, records parts, adds photos and completes the work. Fixora staff review diagnosis cases in the Operations console. Everything else staff do (create companies, verify credentials, approve technicians, set policies) is done by an engineer with a script, not a screen.

### 1.2 The five apps and where they run

| Persona | App | Staging address | Notes |
|---|---|---|---|
| Homeowner | homeowner-web | https://fixora-staging-homeowner.nawazcoded.me | Phone-first. Test on a phone and a laptop. |
| Contractor administrator | contractor-web | https://fixora-staging-contractor.nawazcoded.me | Laptop. |
| Technician | technician-web | https://fixora-staging-technician.nawazcoded.me | Phone-first. |
| Fixora staff reviewer | operations-web | **No public address.** Run locally on port 3003 | Needs an engineer. Section 6. |
| Fixora administrator | management-web | **No public address.** Run locally on port 3005 | Only an empty shell. Section 8. |

The three public apps may ask you to pass a Cloudflare Access login first. Production does not exist yet. **Staging holds synthetic data only. Never enter a real person's name, address, phone or photo.**

### 1.3 Accounts and sign-in codes

- Sign-in is by **emailed one-time code** (Stytch). Homeowners can also use a password or a passkey. Technicians, contractor administrators and staff use email code only.
- Use plus-addresses of the founder mailbox, for example `kfnawaz+fx-homeowner1@...`, `+fx-admin1`, `+fx-tech1`. The code goes to that mailbox.
- A person is a **separate browser profile** (or a private window). Do not sign two personas into one profile.
- Codes expire. If one is rejected, use "Send a new code".

### 1.4 Who prepares the data (Test Data Prep)

Many tests need records that no screen can create. An engineer must do the following once, in order, using `scripts/staff/staff-call.mjs` (full steps are in `docs/runbooks/onboarding-staging-run.md`, `dispatch-staging-run.md` and `staff-script.md`). **Ask the engineer to confirm each tier before you start the personas that depend on it.**

| Tier | What must exist | Needed for |
|---|---|---|
| **T0** | Nothing. | Homeowner sign-up, terms, household, property out-of-area path, privacy page, support, notifications page. |
| **T1** | Service region opened with ZIPs **77406 and 77407**. | Homeowner "in area" property, diagnosis start, contractor service areas. |
| **T2** | Company created; first administrator invited (one-time link, not in chat). | Contractor administrator persona. |
| **T3** | Technician invited, accepted, profile submitted; credentials verified by staff; five onboarding policies and the compliance policy active (author and approver must be two different staff); technician approved and **ACTIVE and eligible**; technician holds a trade skill (HVAC, PLUMBING or ELECTRICAL); availability set. | Technician persona offers and jobs. |
| **T4** | A homeowner case submitted, routed to review, and concluded with a result **that has a trade** (use the script, not the Operations screen, see KL-3). Four fulfillment policies active (scheduling, booking-blocks, matching, eligibility-freshness). Matching switch on. | Request a technician, offers, visits, scope. |

**Known state of Staging (read before trusting old fixtures):** the earlier fixture technician is suspended for good and two old requests are frozen. Use **fresh** synthetic technicians and requests. Some fixture policy versions may already be retired, so ask the engineer to list active policies before T3/T4.

### 1.5 How to record results

For each test case write one of: **Pass**, **Fail**, **Blocked** (a precondition was missing), **N/A** (not built, see section 12). For a Fail record the screen, what you did, what you saw, the time (with time zone), and any text such as "Support reference: abc123" shown on the error box. Take a screenshot.

Severity: **S1** cannot continue or data wrong, **S2** wrong behaviour with a workaround, **S3** wording or layout, **S4** suggestion.

### 1.6 Things that look broken but are by design

- Almost all legal, privacy, safety and result wording says **"Placeholder, not for release"**. That is expected.
- No price, estimate, payment, receipt, review or history screens exist anywhere.
- No AI result on Staging. A submitted case waits for a **person** to publish a result.
- No Google or Apple sign-in. No household invite or promote screen. The homeowner never sees the technician's name, photo or phone.
- Account deletion, waitlist deletion and data erasure **record the request only**. Nothing is deleted yet.
- Times are shown in **UTC** on technician schedule, availability and reschedule screens, and in the property or job-area time zone elsewhere.
- Payments, payouts, performance reports and complaints are not built.

---

## 2. Shared tests (run once per app: homeowner, contractor, technician)

Replace `<app>` with the app under test.

| ID | Test | Steps | Expected | Result |
|---|---|---|---|---|
| SH-01 | Entry page, signed out | Open the app address. | Entry page with a "Sign in" link (homeowner: "Take care of your home with Fixora"; contractor: "Fixora for service companies"; technician: "Fixora for technicians"). | |
| SH-02 | Email-code sign-in | Sign in, enter email, "Email me a code", enter the emailed code, "Continue". | Lands on the app home (`/home` or `/dashboard`). | |
| SH-03 | Wrong code | Enter a wrong code. | "Something needs fixing". Email and form stay. | |
| SH-04 | Expired or reused code | Use a code after requesting a newer one, or wait. | "That code or link has expired. Ask for a new one and try again." | |
| SH-05 | Send a new code | Press "Send a new code". | "We sent a new code to <email>." New code works. | |
| SH-06 | Use a different email | Press "Use a different email". | Returns to the email field. | |
| SH-07 | Too many attempts | Enter wrong codes repeatedly. | "Too many attempts". Wait, then retry works. | |
| SH-08 | Protected page redirect | While signed out, open a deep link such as `/property` (homeowner) or `/technicians` (contractor) or `/offers` (technician). | Sent to sign-in. After sign-in returns to that page. | |
| SH-09 | Already signed in | Open the entry page while signed in. | Goes straight to the home page. | |
| SH-10 | Sign out | Press "Sign out". | Back to entry page. Back button does not show protected content. | |
| SH-11 | Session ended | Leave the page until the session expires (or ask the engineer to expire it). | Page stays, a "Your session has ended" panel with sign-in appears. What you typed is kept. After sign-in the work continues. | |
| SH-12 | Offline | Switch the device to airplane mode and press an action. | "You are offline". Nothing is sent. Back online, "Try again" works. (Only technician findings are queued.) | |
| SH-13 | Error reference | When any error box shows "Support reference", note it. | A reference id is present on unexpected errors. | |
| SH-14 | Health | Open `/health`. | `{"status":"ok"}`. | |
| SH-15 | Not found / no access | Open a made-up path such as `/nonsense`, and another person's record id. | "Not found" or "You do not have access". Never another person's data. | |
| SH-16 | Responsive | View each page at phone width and laptop width. | Readable, no sideways scrolling, buttons reachable. | |
| SH-17 | Keyboard | Tab through a form with the keyboard. | Focus visible and in logical order. Skip link works. | |

---

## 3. Persona H: Homeowner

Run on Staging homeowner address. Create at least two homeowners: **H1** (new, step by step) and **H2** (for password, passkey and negative tests).

### 3.1 Sign-up, password and passkey

| ID | Test | Steps | Expected | Result |
|---|---|---|---|---|
| H-01 | Sign in offers three methods | Open `/sign-in`. | Email code, password, and (if browser supports) "Sign in with a passkey". "Create an account with a password" link. No Google/Apple. | |
| H-02 | Create account with password | `/sign-up`: email, "Email me a code", enter code, choose password, "Create account". | Signed in and taken to `/home` (or terms). | |
| H-03 | Weak password | At the password step enter a very weak password. | Provider's own reason is shown. Account not created. | |
| H-04 | Existing address | Sign up with an address that already has an account. | Same screens appear; nothing reveals that the address exists. | |
| H-05 | Expired sign-up | Wait out stage 3 and submit. | "Start again" button. | |
| H-06 | Password sign-in | `/sign-in`, email and password. | Signed in. | |
| H-07 | Wrong password | Wrong password. | "Something needs fixing". | |
| H-08 | Forgot password | `/forgot-password`, enter email. | "Check your email: if that address has an account, we sent a message…" (same text for unknown addresses). | |
| H-09 | Reset password | Open the emailed link, choose new password. | Signed in, goes to `/home`. Old password no longer works. | |
| H-10 | Reset link reused | Open the same link again. | "This link no longer works" with "Ask for a new link". | |
| H-11 | Unverified account | Sign in by password before the email is verified (if reproducible). | `/account/pending` "Your account is almost ready"; email code verifies it, then continues. | |
| H-12 | Add a passkey | `/account/passkeys` (link on Home). "Add a passkey". | "The passkey was added." Listed. Needs a sign-in from the last 15 minutes, otherwise "Sign in again to continue". | |
| H-13 | Sign in with passkey | Sign out, use "Sign in with a passkey". | Signed in. | |
| H-14 | Remove a passkey | "Remove <label>", then "Confirm remove". | "The passkey was removed." "Keep it" changes nothing. | |
| H-15 | Restricted account | Ask the engineer to suspend a test account, then sign in. | `/account/restricted` "Your account is restricted". No changes possible. | |

### 3.2 Terms, household, home

| ID | Test | Steps | Expected | Result |
|---|---|---|---|---|
| H-20 | Terms | First sign-in goes to `/onboarding/terms`. | Placeholder terms, "Accept and continue". No consent checkbox. | |
| H-21 | Create household | `/onboarding/household`, "Create my household". | Goes to `/home`. Household shown with your role (owner). | |
| H-22 | Household page | Open the household from Home. | Member count (1), created date, "Back to your home". | |
| H-23 | Household of another person | Paste another account's household id URL. | "You do not have access" or "Not found". | |
| H-24 | Skip terms | Try opening `/home` directly with a brand-new account. | Redirected to terms, then household. | |

### 3.3 Add a home and the service area

| ID | Test | Steps | Expected | Result |
|---|---|---|---|---|
| H-30 | Form validation | `/property/onboard`, leave fields blank or wrong. | Messages: street, city, two-letter state, five-digit ZIP, "That is too long." | |
| H-31 | In-area home (T1) | Enter an address with ZIP **77406** or **77407**, Continue. | "Your home is saved", status "Saved as a draft", market and region shown. "Setting up access to your home." then links to add equipment or finish. | |
| H-32 | ZIP+4 | Use `77406-1234`. | Accepted. | |
| H-33 | Out of area | Use another ZIP (e.g. 10001). | "Fixora does not serve your area yet". Waitlist checkbox and "Join the waitlist" (disabled until ticked), "Save this address as my home", "Change the address". | |
| H-34 | Join waitlist | Tick consent, "Join the waitlist". | "You are on the waitlist" with link to `/waitlist`. | |
| H-35 | Save out-of-area home | "Save this address as my home". | Saved, but says Fixora does not serve this area yet, nothing to book. | |
| H-36 | Reload loses the draft | Type an address, reload. | Fields empty (address is not stored). | |
| H-37 | Add equipment (optional) | "Add equipment details", add a system (Heating and cooling), add equipment (Furnace, model, serial). | "Added so far" lists it. | |
| H-38 | Wrong equipment for system | Pick an equipment type that does not fit the system. | "That kind of equipment does not fit the chosen system…". | |
| H-39 | Skip and finish | "Skip for now" / "Finish". | `/property/onboard/done` "Your home is added" with address, status, market, and what you added. | |
| H-40 | Waitlist page | `/waitlist`. | ZIP entries with "Leave the waitlist". "Your consent" with "Withdraw my consent". Empty state when none. | |
| H-41 | Leave and withdraw | "Leave the waitlist", then "Withdraw my consent". | Entries gone; consent shows not agreed. (Data is not actually deleted yet.) | |

### 3.4 Property dashboard and equipment

| ID | Test | Steps | Expected | Result |
|---|---|---|---|---|
| H-45 | Property page | `/property`. | Address, links to start diagnosis and equipment list, "What we know, and how" with provenance labels ("Provided by you"). | |
| H-46 | Several homes | Add a second home. | A picker "Your homes" appears. | |
| H-47 | No homes | New account with no home. | "No homes yet" and "Add your home". | |
| H-48 | Equipment list | `/property/equipment`. | Table of type, model, serial ("Not stated" when empty). Empty state with "Add equipment". | |
| H-49 | Equipment details | Open one item. | Facts with provenance, "Show history" loads on request. | |
| H-50 | Maintenance and warranty | `/maintenance` (shown on Staging only, labelled INTERIM). Add maintenance, add a warranty entry, "Review and confirm", "Confirm". | "Fixora recorded the entry." Appears labelled "Entered by your household". | |
| H-51 | Correct an entry | "Correct this entry". | "Fixora recorded the correction." "Show earlier versions" shows the first version. | |
| H-52 | Maintenance validation | Blank subject, non-existent date, end before start. | "Enter this.", "Enter a date that exists…", "The end date is before the start date." | |

### 3.5 Diagnosis

| ID | Test | Steps | Expected | Result |
|---|---|---|---|---|
| H-60 | Start a diagnosis | `/diagnose`, pick home, "Start". | Goes to intake. Open cases listed below for resuming. | |
| H-61 | Intake questions | Answer "Tell us about the problem" (Step 1 of 2) and safety questions (Step 2 of 2). Leave a required answer blank. | Inline error on the blank. "Back to the previous step" works. | |
| H-62 | Safety outcome | Finish the safety questions. | "Please read this" with a sentence and "Continue to add photos or video" (Staging has no active safety policy, so expect "held for a person", not a stop). | |
| H-63 | Consent for media | `/diagnose/capture`. | Consent checkbox required; narration optional. "No thanks" leads to "No photos or video" with "I changed my mind". | |
| H-64 | People in the picture | Confirm the statement. | Continue to add files. | |
| H-65 | Upload from device | "Choose photos or video", add a JPG and a short video. | Each shows state ("Ready to send"). HEIC photos accepted. | |
| H-66 | Camera | "Open the camera", take a photo or record. | Works on a phone. Denied camera shows a notice, file picker still works. Camera is unavailable on every other page. | |
| H-67 | Bad files | Add an empty file, an unsupported type, a file over the limit, more than 13 files. | "That file is empty.", "That kind of file is not accepted.", "That file is larger than this case accepts.", "This case cannot take more files." | |
| H-68 | Remove and retry | Remove a file; interrupt a large upload and Resume. | "Remove it" works. Offline: "You are offline. Press Resume when you are back online; nothing was lost." | |
| H-69 | Withdraw consent mid-upload | "Withdraw my consent for photos and video". | Uploads in flight stop. | |
| H-70 | Send the case | "Send my case". | "Your case was sent" with "See progress". Files cannot be added afterwards. | |
| H-71 | Progress screen | `/diagnose/status`. | One current step with words. Refreshes on its own. On Staging it waits "for a person". | |
| H-72 | Case not open for answers | Reopen intake of a sent case. | "This case is not open for answers". | |
| H-73 | Result (after T4 staff step) | After staff publish a result, open `/diagnose/result`. | Safety instruction first, then Summary, Details, Confidence, "What is not known", "Next step", "Booking". No price. "This does not look right" opens Support. | |

### 3.6 Request a technician and follow the visit (needs T3 and T4)

| ID | Test | Steps | Expected | Result |
|---|---|---|---|---|
| H-80 | Booking offer present | On the result, "Request a technician". | Link present only when policies are active. If absent, `/diagnose/book` says "Requests are not available for this result". Note which. | |
| H-81 | Choose times | Tick several offered arrival blocks (8-12 and 12-5, Mon to Sat, 1 to 14 days ahead). | "Choose up to N" limit enforced. "Review request". | |
| H-82 | Review and send | "Check your request", "Send request". | "No technician is booked yet and no appointment time is confirmed." then request page. "Change times" goes back. | |
| H-83 | Request status | `/diagnose/request`. | "Looking for a technician". Refreshes. | |
| H-84 | Technician assigned | After the technician accepts. | "A technician is assigned". No technician name, photo or phone (by design). | |
| H-85 | Appointment scheduled | After the technician sets the visit time. | "Your appointment is scheduled" with window in the property's time zone. | |
| H-86 | Change the time | "Change the time", pick a window, "Ask for this time". | "Fixora confirmed the new time." Technician sees the change. Refusals say nothing was changed. | |
| H-87 | Cancel the appointment | "Cancel", "Only this visit", choose a reason, "Confirm cancellation". (Where only the visit can be cancelled, the button is "Cancel this appointment".) | The form says that you are not charged until the technician is on the way, and that only the visit is cancelled. Then "Fixora confirmed the cancellation." Once the technician is on the way: no button, "This visit can no longer be cancelled here.", and "Need to cancel?" says that only a person at Fixora can stop the visit, with "Contact support". | |
| H-88 | No technician available | Book when no technician matches. | "No technician is available" or "waiting for a person at Fixora". | |
| H-89 | On the way / arrived | Technician taps their buttons. | Homeowner sees "Your technician is on the way" (not live tracking) then "has arrived". | |
| H-90 | Cancel the whole request | "Cancel", "The whole request", choose a reason, "Cancel the whole request". (Without a visit, the button is "Cancel this request".) | Before you confirm, the page says what ends and that you are not charged until the technician is on the way. Then "This request was cancelled". "Do not cancel" and "Keep the request" change nothing. | |

### 3.7 Scope of work and scope change (needs a technician to confirm scope first)

| ID | Test | Steps | Expected | Result |
|---|---|---|---|---|
| H-95 | Scope page | `/service/<requestId>/scope` (link from "The work" card). | "Technician-confirmed scope", version number, scope versions, work status words. Read-only. No price in the homeowner view. | |
| H-96 | Before any scope | Open the page before the technician confirms. | "No scope of work is confirmed for this visit." | |
| H-97 | Scope change waiting | Technician requests a change. Open `/service/<id>/scope-change`. | "The scope approved now" and "The scope the change proposes". Buttons Approve and Decline. | |
| H-98 | Approve | "Approve the change", "Yes, approve the change". | Recorded. Technician sees "Approved by the homeowner". Needs a sign-in within 15 minutes. | |
| H-99 | Decline | Repeat with a new change and Decline. | Recorded. Technician sees the choice screen (continue under current scope, or stop). | |
| H-100 | Recent sign-in required | Wait over 15 minutes then answer. | "Sign in again to continue", answer after re-sign-in. | |
| H-101 | Only the requester can answer | (Needs a second household member, see KL-1.) | Other members read only: "This app does not offer you an answer to this change." | |
| H-102 | Stale answer | Answer from two tabs. | Second one says nothing was recorded and re-reads. | |

### 3.8 Notifications, preferences, privacy, support

| ID | Test | Steps | Expected | Result |
|---|---|---|---|---|
| H-110 | Notifications | `/notifications`. | "You have no notifications." (no templates are seeded on Staging). Header badge shows unread count if any. | |
| H-111 | Preferences | `/account/preferences`. | "In this app" topics: Service updates, Account notices, Marketing messages (needs marketing consent). Toggle shows a confirm step, then "Fixora recorded <topic> as on/off." | |
| H-112 | Consents | `/account/privacy`. Grant and withdraw each of the five consents. | "The consent was recorded." / "…withdrawn." "History of …" shows entries. | |
| H-113 | Data export | "Request a copy". | "Your copy is being prepared", then "Your copy is ready" with "Download my copy" (link valid 7 days). Needs recent sign-in. | |
| H-114 | Request deletion | "Request deletion". | "Your deletion request is recorded. You can cancel it until it is due." Page states nothing is deleted yet. Then "Cancel the deletion request". | |
| H-115 | Close account | **Use a throwaway account.** "Close my account". | "Your account is closed". Permanent. Cannot sign back into normal use (restricted). | |
| H-116 | Support | `/support`. | An example phone number, address and hours, "The support line is not open yet. (Placeholder)", three links to what you can do now, app version and build id. No contact form. | |
| H-117 | Install prompt | After completing a first task on a phone. | "Add Fixora to your home screen" offer appears once, never during forms. | |
| H-118 | Update notice | After a new deployment while the app is open. | "Update now / Not now". | |

---

## 4. Persona C: Contractor administrator (needs T2)

The administrator gets a one-time invitation link from staff. **Never paste the link into chat.** Note the link opens on the contractor address but hands off to the technician app (KL-2).

| ID | Test | Steps | Expected | Result |
|---|---|---|---|---|
| C-01 | Accept the invitation | Open the one-time link. | Page "Your invitation" forwards to the technician app's acceptance screen. Sign in by email code, "Accept invitation". Record exactly where it lands. | |
| C-02 | Incomplete or reused link | Open the link with part removed; reuse a used link. | "That link looks incomplete…" / "This invitation cannot be used". | |
| C-03 | No company yet | Sign in as a person with no membership. | Dashboard "No organization yet". | |
| C-04 | Dashboard | `/dashboard`. | Company legal name as heading, "Your role: Administrator". Nothing else (no alerts or tiles). | |
| C-05 | Navigation | Check the menu. | Dashboard, Technicians, Availability, Company profile, Service areas, Credentials, Insurance, Team and roles, Jobs. | |
| C-06 | Edit company name | `/profile`, change legal name, "Save profile". | "Profile saved." Dashboard shows new name after reload. | |
| C-07 | Name validation | Blank, over 200 characters, control characters. | "Enter the legal name…", "…at most 200 characters.", "Remove the special characters." | |
| C-08 | Accept agreement | Agreement panel. | If available: "Accept version INTERIM-2026-11", then "Agreement accepted" with date. If not available: "The agreement is not available yet". | |
| C-09 | Add licence | `/credentials`, kind Licence, code `FIXTURE_TRADE_LICENCE`, number, issuer, jurisdiction `US-TX`, expiry, "Submit credential". | Row appears as **Submitted**. Form clears. | |
| C-10 | Credential validation | Lowercase code, jurisdiction `TX`, expiry before issue date. | Field messages. Nothing submitted. | |
| C-11 | Upload a document | Small PDF on a Submitted row. | "Document received. It has not been reviewed." Status stays Submitted. | |
| C-12 | Bad upload | Wrong type, empty file, too large. | "That file cannot be accepted. Choose a different file." | |
| C-13 | Cannot self-verify | Look for verify buttons. | None. Only staff verify. After staff verify, status shows **Verified**. | |
| C-14 | Insurance | `/insurance`, record `FIXTURE_LIABILITY_RECORD`, carrier, policy number, start date, expiry, upload PDF. | Row Submitted. Text says Fixora has not published requirements. Expiry before start refused. | |
| C-15 | Service areas | `/service-zones`, add region and ZIP 77406, "Add area", "Save service areas". | "Service areas saved." Persists after reload. Tags "In coverage". | |
| C-16 | Duplicate / closed region | Add the same area twice; pick a region marked "(not open yet)". | "That area is already in the list." Tag "In a region that is not open yet". | |
| C-17 | Remove an area | Remove and save. | Gone after reload. | |
| C-18 | Technician areas | Use "Service areas of" a technician. | Same behaviour per technician. | |
| C-19 | Invite a technician | `/technicians/invite`, leave "No, they are new", "Create invitation". "Yes, they were here before" makes a link and no new row. | One-time link shown once with "Copy link". New row "Invited" appears on the roster. | |
| C-20 | Link shown once | Press "Done, I have copied the link", then reload. | "The link is no longer shown." | |
| C-21 | Roster | `/technicians`. | Rows "Profile started ...", or "Open place, made ..." while nobody has started, with the code; status and date. "Show more" paging. Empty state when none. | |
| C-22 | Technician detail | Open one. | Status, "Eligible"/"Not eligible" with reason codes, credentials panel (add and upload), skills. Each part loads separately. | |
| C-23 | Eligibility changes | After staff verify, approve and activate. | Records show Verified, status Approved/Active, Eligible. | |
| C-24 | Availability | `/availability`. | Read-only list of technician windows in UTC, or "No availability windows set." | |
| C-25 | Team and roles | `/team`, "Change roles of member…", tick roles, "Review change", "Yes, change roles". | List reloads with new roles. | |
| C-26 | Last administrator rule | Remove Administrator from the only administrator. | "A company must always have at least one administrator. Make someone else an administrator first." | |
| C-27 | Company members | `/technicians/members`, Remove, "Yes, remove". | Row disappears. Removed person loses access on next request. | |
| C-28 | Cannot remove last admin | Remove the only administrator. | "The last administrator cannot be removed. Add another administrator first." | |
| C-29 | Jobs counts | `/jobs`. | Tables "Assignments" and "Work orders by state" with counts; "Show all states" opens the rows at zero. "Refresh" reads again. Counts only, no list of jobs. | |
| C-30 | Technician-role person | Sign in as a member who is a technician only. | Only Dashboard in menu, message that technician work is in the technician app. Admin URLs say "You do not have access". | |
| C-31 | Two companies | A person who administers two companies. | "We could not choose your organization" (switching not built). | |
| C-32 | Sign-out and redirect | Sign out, open `/team`. | Redirects to sign-in. | |

---

## 5. Persona T: Technician (needs T3 for work; accept page needs only an invitation)

| ID | Test | Steps | Expected | Result |
|---|---|---|---|---|
| T-01 | Accept company invitation | Open the one-time link from the administrator, sign in by email code, "Accept invitation". | "You have joined" with "Open my technician profile". Account created if none. | |
| T-02 | Invalid link states | Link incomplete, reused, expired (7 days). | "That link looks incomplete" / "This invitation cannot be used". Opening it without the part after `#` explains where to open it from. | |
| T-03 | Already a member | Open the link again after accepting. | "You are already part of this company". | |
| T-04 | Before invitation | Sign in with an address with no account. | "Finish setting up your account". | |
| T-05 | Profile home | `/home`. | Company name, Status badge, what it means, "Service profile: Approved / Not approved yet", onboarding progress list. | |
| T-06 | Start profile | "Start your technician profile". | "Your profile is started". Then "Submit profile for review", then "Your profile is submitted." | |
| T-07 | No profile | Account with no technician slot. | "No technician profile". | |
| T-08 | Statuses | As staff move the technician forward. | Home shows the matching status text through Review, Approved, Active. Training and practice-test steps say content is not available (not built). | |
| T-09 | Credentials | `/credentials`. | "Can you take new work?" Yes/No with reasons, credentials list with statuses, "Check with Fixora again". Technician cannot add credentials here. | |
| T-10 | Availability | `/availability`, "Add a window" (UTC), "Save availability". | "Saved. Fixora confirmed it." Reload keeps it. Window ending before start is refused. | |
| T-11 | Offers list | `/offers`. | Open offers with trade, area, time left, homeowner windows. Refreshes every 30 seconds. Empty: "No offers right now…". | |
| T-12 | Open an offer | "Open this offer". | Trade, area, windows, expiry, "Accept this job", "Decline". | |
| T-13 | Accept | "Accept this job". | "Accepted. Fixora confirmed it." and "Your assignment" without name or address. | |
| T-14 | Decline | "Decline", "Confirm decline". | "Declined. Fixora confirmed it." "Keep the offer" cancels the prompt. | |
| T-15 | Two technicians race | Two eligible technicians accept the same offer. | One wins, the other sees "Another technician accepted first". | |
| T-16 | Expired offer | Leave an offer unanswered for 2 hours. | "This offer has expired. It cannot be acted on." Moves to "No longer open". | |
| T-17 | Withdrawn offer | Staff withdraw an offer while open. | "This offer was withdrawn". | |
| T-18 | Double tap | Press Accept twice, or from two tabs. | One assignment only. | |
| T-19 | My jobs | `/jobs`. | Each job with trade, area, homeowner windows, links to visit time and brief. Empty: "No jobs". | |
| T-20 | Set visit time | `/jobs/<id>/visit-time`, choose day and start, "Send this visit time". | "Visit time set. Fixora confirmed it." Homeowner sees "Your appointment is scheduled". | |
| T-21 | Visit time refusals | Pick a time outside availability, one that overlaps another visit, or in the past. | Each has its own message, for example "That window is not inside your availability" with a link to update availability. | |
| T-22 | No options | No overlap between your availability and homeowner windows. | "No time to offer". | |
| T-23 | Schedule list | `/schedule`. | Appointments with UTC window and state. Empty state links to availability. | |
| T-24 | Appointment page | `/schedule/<id>`. | Window, status, area, link to diagnostic brief. Address and contact appear **only** when the server discloses them. | |
| T-25 | On my way | "I'm on my way". | "Marked en route. Fixora confirmed it." Homeowner sees "on the way". | |
| T-26 | Arrived | After en route, "I've arrived". | "Marked arrived." Homeowner sees "has arrived". | |
| T-27 | Out-of-order step | Try to mark arrived before en route (reload to check). | Button not offered, or "Fixora does not allow that step now". | |
| T-28 | Reschedule | "Reschedule", enter new UTC start and end, "Send this window". | Accepted, or refused with a reason. Limit message after allowance is used. | |
| T-29 | Cancel appointment | "Cancel the appointment", choose a reason. | "Cancelled. Fixora confirmed it." Reason is required ("Choose a reason."). | |
| T-30 | Diagnostic brief | `/jobs/<id>/brief`. | Safety box first, homeowner media, "Preliminary: this is not a confirmed finding and not a scope of work", property context. | |
| T-31 | Accept work order | `/jobs/<id>/findings`, "Accept this job and start your review". | "Job accepted and your review started." | |
| T-32 | Record a finding | "What you found", "Save finding". | "Finding saved." Listed. | |
| T-33 | Correct a finding | "Correct this finding" then save, or "Record a new finding instead". | History keeps the original. | |
| T-34 | Offline finding | Go offline, save a finding, then reconnect. | "Kept on this device, not confirmed yet", sends on reconnect or "Send now". "Forget it on this device" discards. | |
| T-35 | Confirm scope and price | `/jobs/<id>/scope`, enter work, Labor and Materials, "Review the scope and price", confirm twice. | "Scope confirmed. Fixora confirmed it." Version 1 shown. Homeowner scope page now shows it. | |
| T-36 | Price validation | Enter `1,200`, `$50`, `0`, `-5`. | "Type the amount as digits… for example 125.50…" / "An amount must be more than zero…". | |
| T-37 | Start work | "Start work". | "Work started." | |
| T-38 | Request scope change | `/jobs/<id>/scope-change`, copy scope, edit, new price, review, confirm. | "Change requested." Status "Waiting for the homeowner's decision". | |
| T-39 | One change at a time | Request a second while one waits. | "Another change is already waiting for a decision". | |
| T-40 | Homeowner approves | Homeowner approves (H-98). | Status "Approved by the homeowner". New scope version shown. | |
| T-41 | Homeowner declines | Homeowner declines (H-99). | "What happens now?" choose continue or stop, "Record my choice". Cannot be changed afterwards. | |
| T-42 | Record parts | `/jobs/<id>/parts`, part, quantity, maker, model, serial, "Record part". | "Part recorded." Listed. Quantity must be a whole number of 1 or more. | |
| T-43 | Correct a part | "Correct this part". | History kept. | |
| T-44 | Photos | `/jobs/<id>/evidence`, choose kind (Before work, After work, Scope change, Completion), take or choose a photo, "Send the photo to Fixora". | Stages shown, then "Photo attached. Fixora confirmed it." | |
| T-45 | Photo failures | Wrong file type, oversize, network drop mid-upload. | "Fixora does not take this file" / "The photo did not reach Fixora" with retry and "Remove this photo from this page". | |
| T-46 | Completion conditions | `/jobs/<id>/complete`. | Lists required photo counts ("Still needed" / "Done"). Button blocked until met. If unconfigured: "Fixora has not set up what completing a job needs yet." | |
| T-47 | Complete the work | When READY, "Complete the work", "Yes, complete the work". | "Work completed. Fixora confirmed it. The job now waits for the homeowner." Irreversible: do this last on a job. | |
| T-48 | Can't act on another's job | Open a job id belonging to another technician. | "This job is not in your jobs" / "You do not have access". | |
| T-49 | Suspended technician | Staff suspend the technician. | Offers and jobs blocked with explanatory notice. | |
| T-50 | Finding the screens | Try to reach scope, parts, photos and complete from the menu. | Not in the menu. Reach them from Findings, "Go to the scope of work", then links, or by typing the address. Record as a usability finding (KL-4). | |

---

## 6. Persona O: Staff reviewer (Operations console, local only, needs an engineer)

Not public on any environment. The engineer runs the console on `https://localhost:3003` and the API must allow that origin for the session. **Use synthetic data only; the console shows a "not released" banner.**

| ID | Test | Steps | Expected | Result |
|---|---|---|---|---|
| O-01 | Sign-in gate | Open the console, sign in by email code. | Gate states appear in turn: checking access, then sign-in, then second step. | |
| O-02 | Wrong person | Sign in as a homeowner. | "You do not have access". | |
| O-03 | Authenticator set-up | First staff sign-in: "Set up an authenticator app", scan the QR, save recovery codes, enter 6 digits. | "Confirm and continue". Later sessions ask only for the 6-digit code. | |
| O-04 | Wrong authenticator code | Enter a wrong code. | Refused, can retry. | |
| O-05 | Home | `/ops`. | Heading "Operations", link "AI review queue", placeholder text. | |
| O-06 | Queue | `/ops/ai-review`. | "Reviews waiting for a person" table; "Held cases not yet in the queue" table. "Nothing is waiting." when empty. "Refresh" updates. | |
| O-07 | Send to review | In held cases press "Send to review". | "Case <ref> is in the queue. Open the review." | |
| O-08 | Open a review | Open a queue row. | Facts, evidence on click (each read is audited), "What you can do" depends on state. | |
| O-09 | Start review | "Start". | You become the named reviewer. Others see read-only. | |
| O-10 | Another reviewer's review | As a second staff, open a review someone else started. | Read-only with explanation. | |
| O-11 | Send back for more evidence | Below the result, open "Not enough evidence? Ask the household for more", press "Send back to the household", then "Confirm: Send back for more evidence". | Case returns to homeowner as needing more evidence. After 2 returns the server refuses. | |
| O-12 | Write result | "Write the result": recommendation code (from the engineer), the trade, optional note; then "Review the result" (beside it stands what is still missing) and "Confirm: Write the result". | Result published to the household. **No trade is attached** (KL-3), so it cannot be booked. | |
| O-13 | Result not allowed | Try without a usable upload. | Refusal text (no usable media / upload in progress). | |
| O-14 | Safety close | On a safety-escalated case enter guidance reference and version. | Case closed with guidance. Cannot also be given a result or sent to AI. | |
| O-15 | Typed drafts kept | Type a note, let the session lapse, sign back in. | Draft kept in memory until sign-out. | |
| O-16 | 8-hour limit | Session older than 8 hours. | "Your staff session reached its 8-hour limit". Sign in again. | |
| O-17 | Sign out | Sign out. | Drafts cleared. | |

---

## 7. Persona A: Fixora administrator and staff script (engineer-assisted)

There is no screen for most administrator work. These are performed by an engineer using `scripts/staff/staff-call.mjs` while the co-founder watches the effect in the other apps. **Two different staff identities are needed** (author and approver of a policy must differ). Each row names the effect to verify.

| ID | Test (script operation) | Effect to verify | Result |
|---|---|---|---|
| A-01 | Fail-closed baseline: list policies | No active versions. Technician approval and booking are refused. | |
| A-02 | Open service region with ZIPs 77406 and 77407 | Homeowner H-31 now works. Contractor service areas shows the region. | |
| A-03 | Create trades and skills (HVAC, PLUMBING, ELECTRICAL) | Contractor service-area trade list appears. | |
| A-04 | Create the company and invite its administrator | Contractor persona C-01 possible. Link shown once. | |
| A-05 | Verify technician and company credentials | Contractor and technician screens show **Verified**. | |
| A-06 | Author, approve and activate policies by two staff | Author cannot approve own version. Activation needs a sign-in within 15 minutes. | |
| A-07 | Confirm onboarding steps, approve, activate technician | Technician home shows Approved then Active. Eligibility "Eligible". | |
| A-08 | Revise technician skills (independent staff) | Technician receives offers for that trade. | |
| A-09 | Held case to review to conclude with result and trade | Homeowner result appears with "Request a technician". | |
| A-10 | Dispatch: list candidates, offer a job, assign, escalate | Technician sees an offer or an assigned job. | |
| A-11 | Take over a service request | Request moves to staff-managed state. Refused once the technician is on the way. | |
| A-12 | Self-approval refusals | Try approving your own company's record. | Refused with a self-approval message. | |
| A-13 | Staff session rules | Use a session with one factor, or older than 8 hours. | `AUTH_MULTI_FACTOR_REQUIRED`, `AUTH_SESSION_TOO_OLD`. | |
| A-14 | Idempotency | Repeat a call with the printed idempotency key. | Replays the stored result, applies once. | |
| A-15 | Clean-up | Retire fixture policy versions, remove the temporary local console origin. | Done and logged. | |

---

## 8. Persona M: Management console (local only)

Only a gate and an empty page exist. Run locally on port 3005.

| ID | Test | Steps | Expected | Result |
|---|---|---|---|---|
| M-01 | Not public | Look for a Staging address. | None exists. | |
| M-02 | Gate | Sign in as a platform administrator. | Same second-step flow as Operations. | |
| M-03 | Non-admin | Sign in as an ops-agent or homeowner. | "You do not have access". | |
| M-04 | Empty shell | `/manage`. | "No management screens are available yet." | |
| M-05 | Offline | Go offline. | Actions switch off with a notice. | |

---

## 9. Cross-persona end-to-end journeys

Run these in order with several browser profiles. They are the real product story.

| ID | Journey | Steps | Expected | Result |
|---|---|---|---|---|
| J-01 | **Company onboarding** | A-04, C-01, C-19, T-01, T-06, C-09, C-11, C-14, C-15, A-05, A-06, A-07, A-08, then T-09 and C-23. | Technician ends ACTIVE and eligible, shown consistently in the contractor and technician apps. | |
| J-02 | **Diagnose to result** | H-02 (new homeowner), H-20, H-21, H-31, H-60 to H-70, then O-06 to O-08 or A-09, then H-73. | Homeowner submits, staff review, result appears with a booking offer. | |
| J-03 | **Book to completed visit** | H-80 to H-83, T-11 to T-13, T-20, H-85, T-25, T-26, H-89, T-31 to T-37, T-42, T-44, T-47. | Every state change appears in both apps within about a minute. | |
| J-04 | **Scope change** | T-38, H-97, H-98 or H-99, T-40 or T-41. | Both sides agree on state. Only the requester can answer. | |
| J-05 | **Reschedule and cancel** | H-86, H-87, T-28, T-29. | Each side sees the other's change. | |
| J-06 | **Nobody takes it** | Book while no technician is eligible, or leave the offer 2 hours. | Homeowner sees "waiting for a person" or "No technician is available". Staff can dispatch (A-10). | |
| J-07 | **Technician suspended mid-job** | A-11 after assignment. | Homeowner request is taken over, technician is blocked. | |
| J-08 | **Privacy** | H-112 to H-115 on a throwaway account. | Consent, export, deletion request recorded. Nothing erased. | |

---

## 10. Security and safety checks (any tester)

| ID | Test | Expected | Result |
|---|---|---|---|
| X-01 | Use a homeowner session on the contractor and technician apps. | No company data. Sign-in works but no memberships. | |
| X-02 | Paste a request id of another homeowner into `/diagnose/request?request=` and `/service/<id>/scope`. | Not found or no access. | |
| X-03 | Contractor administrator opens another company's technician id. | Refused. | |
| X-04 | Technician opens another technician's offer, appointment or job. | Refused. | |
| X-05 | Open the technician app brief or photos link after the job ends. | Media not available after closure. | |
| X-06 | Reuse a one-time invitation link or reset link. | Refused. | |
| X-07 | Try script injection in text fields (`<script>alert(1)</script>`). | Shown as plain text, never executed. | |
| X-08 | Tester sees customer name, address or phone in the technician app **before** arrival. | Must not appear (decision OD-W4-05/06/09). | |
| X-09 | Open an upload link directly after it expires. | Link no longer works. | |
| X-10 | Look for price, estimate or do-it-yourself advice on any homeowner screen. | None may appear. | |
| X-11 | Emergency wording | Describe a gas smell or fire in the diagnosis answers. | A safety stop or held-for-person outcome, never a booking. (Placeholder wording.) | |

---

## 11. Known limitations to record, not report as new bugs

| # | Limitation |
|---|---|
| KL-1 | There is no screen to invite, remove or promote a **household member**. Tests that need a second household member (H-101) are blocked until an engineer adds one. |
| KL-2 | The contractor invitation link only forwards to the technician app, which does the accepting. Runbook wording says the contractor app accepts. Record what actually happens. |
| KL-3 | Writing a result on the Operations screen **cannot attach a trade**, so the homeowner cannot book from it. Engineers publish bookable results with the script. Results written before this was fixed cannot be booked either. |
| KL-4 | Technician screens for scope, scope change, parts, photos and completion have no menu link. They are reached from Findings or by typing the address. |
| KL-5 | The invite page may still show "Technician sign-in is not open in the live environments yet, so do not send this link to anyone yet." Check if it is stale. **Done 2026-12-30:** it was stale and is gone. Technicians signed in on Staging from 23 to 26 November (`FIX-VS-003-plan.md` section 7.6, `FIX-VS-004-plan.md` section 10). The page now says that you send the link yourself. |
| KL-6 | Contractor and Operations lists name a technician by the day they started their profile, with a short code behind it ("Profile started Dec 30, 2026 abcd1234"; "Open place, made Dec 28, 2026" while nobody has started), not by their name: Fixora does not store a person's name yet (OD-CON-004-02). A company is shown by its legal name to staff who may read it. |
| KL-7 | Operations and Management have no public address and use fixture rules. Staff session hand-off to the script may have changed (HttpOnly cookie); ask the engineer for the current method. |
| KL-8 | The homeowner "Your technician" card is permanently empty (decision open). |
| KL-9 | Notifications inbox is empty on Staging (no templates seeded). |
| KL-10 | Offer expiry is 2 hours, so any expiry test takes about 2.5 hours. Matching runs about once a minute and only when the matching switch is on. |
| KL-11 | Staging technician credential `FIXTURE_SHORT_LIVED` expired on 2026-11-25 and blocked matching until cleared. If a technician stops receiving offers, ask for an eligibility check first. |
| KL-12 | The progress website may lag the repository; the authoritative state is `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` on `main`. |

---

## 12. Specified but not built (mark N/A, do not file as bugs)

**Homeowner:** payment, price or estimate, service history, sign-off and review, `/book` as its own screen, account hub, technician name, photo and live tracking, Google and Apple sign-in, household invitations.
**Technician:** `/today`, job workspace, navigation, earnings, sync centre, password or passkey sign-in, training and practice-test screens, viewing a photo again after attaching it, installable app and push.
**Contractor:** payouts, performance view, job list and detail, organization switching, notification screen, expiring-credential alerts.
**Operations:** dispatch exceptions, credential review, payment, complaint and claim queues. Only the AI review queue exists.
**Management:** every screen after the empty shell.
**Platform:** real data erasure, production environment, email delivery of invitations (administrator copies the link by hand).

---

## 13. Sign-off sheet

| Persona | Tests | Pass | Fail | Blocked | N/A | Tester | Date |
|---|---|---|---|---|---|---|---|
| Shared (SH) | 17 | | | | | | |
| Homeowner (H) | 70+ | | | | | | |
| Contractor (C) | 32 | | | | | | |
| Technician (T) | 50 | | | | | | |
| Staff reviewer (O) | 17 | | | | | | |
| Administrator and script (A) | 15 | | | | | | |
| Management (M) | 5 | | | | | | |
| Journeys (J) | 8 | | | | | | |
| Security (X) | 11 | | | | | | |

**Suggested order for a first pass (about one day):** Test Data Prep (section 1.4) → SH on all three apps → Homeowner H-01 to H-52 (needs only T0 and T1) → Contractor (T2) → Technician onboarding T-01 to T-10 → staff steps → J-02, J-03, J-04 → remaining.
