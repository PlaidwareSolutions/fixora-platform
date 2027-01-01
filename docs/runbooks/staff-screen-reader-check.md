# Staff screen-reader and keyboard check on a Mac

**Owner:** Operations and Management applications (FIX-OPSW-015 and FIX-MGMT-015, section 22 item 7). **Plans:** `docs/implementation/FIX-OPSW-015-plan.md`, `docs/implementation/FIX-MGMT-015-plan.md`.

> **Status: not run.** It waits for both staff applications on Staging, a staff test account and made-up records. The pages were gone through beforehand as a screen reader receives them (its list of headings, names and messages), and what was wrong there was fixed. That is not the same as a person listening. Nothing below has been tried with a real screen reader yet; where a menu of the Mac is named, it may be worded a little differently on yours.

## What this is, in plain words

Some staff cannot see the screen. A program reads it aloud to them, and they use the keyboard in place of the mouse. On a Mac this program is built in and is called VoiceOver. You do the same for a while and write down where Fixora is confusing. You need no technical knowledge and nothing to install.

**It is cut into parts of 20 to 30 minutes.** Each part stands alone: do one, stop, do the next on another day, or give it to somebody else.

| Part | Application | What | Minutes |
| --- | --- | --- | --- |
| 0 | | learn VoiceOver (each person once) | 20 |
| O1 | Operations | signing in, home, a queue, search | 25 |
| O2 | Operations | a case, the AI review | 30 |
| O3 | Operations | technicians and companies | 30 |
| O4 | Operations | dispatch and service exceptions | 25 |
| O5 | Operations | claims, complaints, incidents | 30 |
| O6 | Operations | payments | 20 |
| O7 | Operations | keyboard only, and large text | 25 |
| M1 | Management | signing in, home, accounts | 25 |
| M2 | Management | audit history and analytics | 25 |
| M3 | Management | markets, trades and prices | 25 |
| M4 | Management | policies and the support contact | 25 |
| M5 | Management | partners and feature flags | 25 |
| M6 | Management | AI versions and campaigns | 25 |
| M7 | Management | keyboard only, and large text | 25 |

## Before you start

- [ ] A Mac with Safari, and headphones or a quiet room.
- [ ] A staff **test** account on Staging that may open every page of the application you check, and your authenticator app. Ask the lead engineer. Never use an account with real work in it.
- [ ] Made-up records on Staging. Each part says which ones it needs. A page without records can still be checked, but only as an empty page.
- [ ] The page open in Safari, VoiceOver still off: Operations `https://fixora-staging-operations.nawazcoded.me`, Management `https://fixora-staging-management.nawazcoded.me`.
- [ ] This sheet on paper or on a second screen.

**Rules.**

1. Use made-up details only. Never type the name, address or email address of a real person.
2. Do not write a code, a password, a name or an email address into this file: it is public.
3. **Only listen, unless a row says otherwise.** Wherever a row says "as far as Go back", press the button that begins with "Review and confirm", listen to what would change, and then press "Go back". Do not press the button that begins with "Confirm:".

## Part 0: learn VoiceOver (20 minutes, once)

**First learn how to switch it off.** Hold **Command** and press **F5**. On a Mac with Touch ID, hold **Command** and press the Touch ID button three times quickly. The same keys switch it on again. By hand: System Settings, Accessibility, VoiceOver. The first time, it may offer a short tour: take it, it is good.

Below, **VO** means: hold **Control** and **Option** together.

| To do | Keys |
| --- | --- |
| Make it be quiet for now | Control |
| Go to the next item, or the one before | VO and right arrow, or left arrow |
| Press the item you just heard | VO and Space |
| Go into something, for example a table; and out again | VO, Shift and down arrow; VO, Shift and up arrow |
| Move inside a table | VO and any arrow |
| Next heading | VO, Command and H |
| A list of all headings, links and buttons on the page | VO and U; left and right arrow change the list; Escape closes it |
| Read everything from here on | VO and A |
| Go to the next field, button or link | Tab (backwards: Shift and Tab) |

- [ ] In Safari open Settings, Advanced, and tick "Press Tab to highlight each item on a webpage".
- [ ] A small dark box shows in writing what VoiceOver says. Leave it on: you can copy from it what you heard.
- [ ] Practise on any page you know until you can find a heading, a link and a button without looking.

## How to check one page

1. Open the page as the row says. Look away from the screen.
2. Listen to the first words. Then go through the headings, and then through the whole page, item by item.
3. Do what the row says, still without looking.
4. Now look, and answer the six questions.

| # | Question | Write Fail when |
| --- | --- | --- |
| 1 | Did you hear which page it is, right after it opened? | you heard nothing, or the name of another page |
| 2 | Did every button, link and field say what it is for? | you heard only "button" or "link", or a number with nothing about it |
| 3 | Was the order sensible, and did the headings take you to the main parts? | it jumped around, or a part had no heading |
| 4 | Could you do what the row asks by ear alone? | you had to look |
| 5 | When something changed or failed, were you told at once, and once? | silence after you pressed, or the same message twice |
| 6 | After you pressed something, were you still near where you were? | the next item was at the top of the page, or you were lost |

**Tick Pass** when all six are fine. Otherwise write **Fail**, the number of the question and what you heard, for example: "5: silence after Refresh". Write **Not reached** when you could not open the page. Never tick a page you did not open.

**"Dimmed"** is VoiceOver's word for a button that is off for now, for example because a field is still empty. The Tab key passes such a button by. That is fine, as long as the page says what is missing.

The short numbers are the first pieces of long references, for example "Case 00000801". VoiceOver may read them digit by digit. That is fine too.

## Operations

The words in quotation marks are what the page really says. "…" stands for a number or a name that differs.

### Part O1: signing in, home, a queue, search

Needs: one open case in a queue.

| # | Page | Go there and do this | You must hear | Pass | What went wrong |
| --- | --- | --- | --- | --- | --- |
| 1 | Signing in | open the address; press the button once with the empty field; then sign in, and enter the code of your authenticator app | what the field is for; an error for the empty field; that a second step is needed | [ ] | |
| 2 | Home `/ops` | press "Refresh" once | "Home - Fixora operations"; the headings "My cases" and "Queues"; how many cases each queue has | [ ] | |
| 3 | A queue `/ops/queues/[queueId]` | open a queue from the table; choose the filter "Oldest first" or another one; then press "Take" on a row and listen, and press "Cancel" | the name of the queue; which filter is "(chosen)"; "Take: case …" and what taking would do; after "Cancel", the button "Take" again | [ ] | |
| 4 | Search `/ops/search` | search for a word that is no reference and no email address; then paste the reference of a case | why the first one cannot be searched; how many records were found; what the link opens | [ ] | |
| 5 | An address that is no page | type `xyz` at the end of the address of the home | that this page was not found, and a way back | [ ] | |

### Part O2: a case, the AI review

Needs: one open case; one diagnosis waiting for a person.

| # | Page | Go there and do this | You must hear | Pass | What went wrong |
| --- | --- | --- | --- | --- | --- |
| 6 | A case `/ops/cases/[caseId]` | open a case from a queue; find out who holds it; go to "Add an internal note", type "Screen reader check" and **do confirm it**; then "Escalate" as far as "Go back" | "Case …"; what each part is; what would change before you confirm; that the note was added; then you are still near the form | [ ] | |
| 7 | The review queue `/ops/ai-review` | open "AI review" from the menu; go through the first row of the table | the two lists by name; for each cell which column it is | [ ] | |
| 8 | One review `/ops/ai-review/[reviewId]` | open a review; listen to the safety questions; press "Show evidence"; one action as far as "Go back" (here the first button has words of its own, such as "Send back to the household", in the line that opens below the first action) | each question with its answer; what each picture is, or that there is none; why an action is off, if one is | [ ] | |

### Part O3: technicians and companies

Needs: one made-up company with one technician and one document.

| # | Page | Go there and do this | You must hear | Pass | What went wrong |
| --- | --- | --- | --- | --- | --- |
| 9 | Waiting for staff `/ops/credentials` | open "Credential review"; type "abc" into the field of "Open a technician"; then a full reference | that "abc" is not a full reference; then a link to open the technician | [ ] | |
| 10 | A technician `/ops/credentials/[technicianId]` | open one; press "Show documents and typed detail"; one "Verify" as far as "Go back"; in "When the technician can work" go through the fields and add nothing | "Open company …" for the company; which document each action is about; what each field of the time is for | [ ] | |
| 11 | A company `/ops/credentials/companies/[contractorId]` | follow the company's link; "Place a staff block on the company" as far as "Go back" | the headings of its parts; what a block would do | [ ] | |

### Part O4: dispatch and service exceptions

Needs: one made-up request in "Waiting for a person (manual dispatch)".

| # | Page | Go there and do this | You must hear | Pass | What went wrong |
| --- | --- | --- | --- | --- | --- |
| 12 | Requests that need a person `/ops/dispatch` | open "Dispatch exceptions"; go through the first row | why the request needs a person, in words | [ ] | |
| 13 | A request `/ops/dispatch/[requestId]` | open it; press "Show technicians for this job"; choose one; "Assign a technician" as far as "Go back" | how many technicians there are and how many can take the job; why one cannot; whom you chose | [ ] | |
| 14 | Service exceptions `/ops/exceptions` | open it; go from heading to heading; "Next page", if it is there | each list by name, and how much is in it or that it is empty | [ ] | |

### Part O5: claims, complaints, incidents

Needs: one made-up work order with a claim, a complaint and an incident.

| # | Page | Go there and do this | You must hear | Pass | What went wrong |
| --- | --- | --- | --- | --- | --- |
| 15 | Claims `/ops/claims` | choose another state in the list; then "Open a claim" with a made-up reference as far as "Go back" | the name of the list after the change; what opening a claim holds back | [ ] | |
| 16 | A claim `/ops/claims/[claimId]` | open one; find out its state and what can be done next | its state; each action's name | [ ] | |
| 17 | Complaints `/ops/complaints` | look up the complaints of the work order | what customers reported; the complaints of that work order | [ ] | |
| 18 | A complaint `/ops/complaints/[complaintId]` | open one; "Triage the complaint" as far as "Go back" | which fields are missing, if the button is off; what would change | [ ] | |
| 19 | Incidents `/ops/incidents` | look up the incidents of the work order; go through the fields of "Open an incident" and send nothing | what each field is for | [ ] | |
| 20 | An incident `/ops/incidents/[incidentId]` | open one and listen | "Incident …" and its facts | [ ] | |

### Part O6: payments, listening only

Needs: one made-up payment with a payout. Without it, check row 21 and write Not reached for the others. **Confirm nothing in this part.**

| # | Page | Go there and do this | You must hear | Pass | What went wrong |
| --- | --- | --- | --- | --- | --- |
| 21 | Payments `/ops/payments` | open "Payments"; go from heading to heading | each list by name, and that a list is empty when it is | [ ] | |
| 22 | A payment `/ops/payments/[paymentId]` | open one; find the amount and the state | the amount with its currency; what happened, in order | [ ] | |
| 23 | A payout `/ops/payments/payouts/[payoutId]` | open it from the payment | the amount, the state, and the way back to the payment | [ ] | |

### Part O7: keyboard only, and large text

Switch VoiceOver **off**. Do not touch the mouse or the trackpad. Use Tab, Shift and Tab, Enter, Space and the arrow keys.

| # | Do this | It must be so | Pass | What went wrong |
| --- | --- | --- | --- | --- |
| 24 | On the home press Tab once, then Enter | "Skip to content" shows first and takes you past the menu | [ ] | |
| 25 | Go through the home, a queue, a case, a technician and a request with Tab | you always see a frame around where you are; the order follows the page; nothing holds you fast | [ ] | |
| 26 | On the case open "Escalate" as far as "Go back", with the keyboard only | after "Review and confirm" you are at the text that says what will change; after "Go back" you are at the button again | [ ] | |
| 27 | Press Command and + in Safari until the page is at 200 %; look at the same five pages | nothing is cut off, nothing lies on top of something else, you never scroll sideways to read a sentence (a wide table may scroll) | [ ] | |

Press Command and 0 to set the size back.

## Management

**In Management confirm nothing at all.** A change here takes effect for everybody on Staging. Every form opens from one line: go to its title and press VO and Space.

### Part M1: signing in, home, accounts

Needs: two staff test accounts.

| # | Page | Go there and do this | You must hear | Pass | What went wrong |
| --- | --- | --- | --- | --- | --- |
| 28 | Signing in | as row 1, on the address of Management | as row 1 | [ ] | |
| 29 | Home `/manage` | listen to all of it | "Home - Fixora management"; what each link is for | [ ] | |
| 30 | Accounts `/manage/access` | go through the list; find "Find" while its field is empty; then type a made-up email address and press it | that "Find" is dimmed at first; then that no account was found | [ ] | |
| 31 | An account `/manage/access/[userId]` | open the **second test account**; open "Give a role", fill in made-up values, as far as "Go back"; open "Reveal the contact addresses" and listen, reveal nothing | the roles held now; whether a line is open or closed; what giving the role would do | [ ] | |

### Part M2: audit history and analytics

| # | Page | Go there and do this | You must hear | Pass | What went wrong |
| --- | --- | --- | --- | --- | --- |
| 32 | Audit history `/manage/audit` | choose an area, press "Show the history"; open one entry; go to the next day with the headings | that the history is being read; day, then entry, then who did it and when | [ ] | |
| 33 | Analytics `/manage/analytics` | go into the table and read one row cell by cell | the column of each cell; why a figure is withheld | [ ] | |
| 34 | One metric `/manage/analytics/[metricKey]` | open a metric from the page before | what is measured; the figures, or that there are none | [ ] | |

### Part M3: markets, trades and prices

| # | Page | Go there and do this | You must hear | Pass | What went wrong |
| --- | --- | --- | --- | --- | --- |
| 35 | Markets `/manage/markets` | open "Rename the region …", type a made-up name, as far as "Go back" | which region the form is about; what would change | [ ] | |
| 36 | Trades and skills `/manage/trades` | open "Add a skill to …"; leave it empty and find out why the button is off | what must be filled in first | [ ] | |
| 37 | Lowest job prices `/manage/pricing` | go into the table and read one row; press "Change the price" or "Set a price" of that row; type 100 as the amount, as far as "Go back" | that the amounts are examples; which trade and place the button and the form are about; what would change | [ ] | |

### Part M4: policies and the support contact

| # | Page | Go there and do this | You must hear | Pass | What went wrong |
| --- | --- | --- | --- | --- | --- |
| 38 | Policies `/manage/policies` | go from heading to heading; open one policy; come back and go to "Look up a policy decision" | the groups by name; what the field wants, and that its button is dimmed while it is empty | [ ] | |
| 39 | A policy `/manage/policies/[policyName]` | press "Show the values of v…"; then open "Create a draft version of …" and listen to its fields | which version is active, and since when; the values with their names | [ ] | |
| 40 | Support contact `/manage/config` | go from heading to heading; open "Set a contact" (or "Change the contact") and listen to its fields; type nothing and find out why the button is off | which contact is on the support pages now, or that there is none; what each field is for, with its example; what must be filled in first | [ ] | |

### Part M5: partners and feature flags

| # | Page | Go there and do this | You must hear | Pass | What went wrong |
| --- | --- | --- | --- | --- | --- |
| 41 | Partners and integrations `/manage/partners` | open "Grant an entitlement to …" and listen to its fields; then "Create a partner" with the empty fields | which partner each form is about; what must be filled in first | [ ] | |
| 42 | Feature flags `/manage/flags` | open "Propose a change of …" and go through it as far as "Go back", if it lets you | whether the flag is on or off, and where; what the change would do | [ ] | |

### Part M6: AI versions and campaigns

| # | Page | Go there and do this | You must hear | Pass | What went wrong |
| --- | --- | --- | --- | --- | --- |
| 43 | AI versions `/manage/ai` | go from heading to heading; open "Propose a prompt or rule change" and listen to its fields | what runs now; what the change would touch | [ ] | |
| 44 | Campaigns `/manage/campaigns` | open "Create a campaign"; leave it empty and find out why the button is off | that nothing promotional is delivered now; what must be filled in | [ ] | |
| 45 | A campaign `/manage/campaigns/[campaignId]` | open one; find its state and its next step | the name of the campaign as the first heading; the state; the next step. The title of the window says only "Campaign": that is meant so | [ ] | |

### Part M7: keyboard only, and large text

Switch VoiceOver **off** and do not touch the mouse, as in part O7.

| # | Do this | It must be so | Pass | What went wrong |
| --- | --- | --- | --- | --- |
| 46 | On the home press Tab once, then Enter | "Skip to content" shows first and takes you past the menu | [ ] | |
| 47 | Go through the home, the accounts, one account, the markets and the audit history with Tab; open and close one line with Space | you always see a frame around where you are; the order follows the page; nothing holds you fast | [ ] | |
| 48 | On the account open "Give a role" as far as "Go back", with the keyboard only | after "Review and confirm" you are at the text that says what will change; after "Go back" you are at the button again | [ ] | |
| 49 | At 200 % look at the same five pages | nothing is cut off, nothing lies on top of something else, you never scroll sideways to read a sentence (a wide table may scroll) | [ ] | |

## The record

Fill in one row for each part you did. No names: this file is public.

| Part | Date | Who (role) | macOS and Safari version | Staging version (the engineer fills this in) | Result: Pass, or the numbers that failed |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

Give the filled tables to the engineer, as a photo or as text. You are done.

**For the engineer.** This covers section 22 item 7 of both requirements when every part is recorded and every Fail is fixed or accepted by the owner in writing. A fix is its own change; this file only records. A test in each application (`src/lib/screen-reader-runbook.test.ts`) fails when it gets a page that this file does not name, or this file names a page it no longer has.
