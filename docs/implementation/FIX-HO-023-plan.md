# FIX-HO-023 - Implementation Plan (photograph an equipment label instead of typing it)

**Requirement:** `docs/requirements/wave-12/FIX-HO-023.md` (Wave 12, sequence 02, P1, homeowner app). **Review tier:** STANDARD; the server's rules (FIX-DIAG-013) do not change.
**Branch:** `req/FIX-HO-023-label-photo`, from `main` joined with `req/client-mobile-homeowner-pages-3` (#965), which redesigns the equipment pages and merges first.
**Why now:** a co-founder who tested onboarding asked for label reading on 2026-12-26. FIX-DIAG-013 is built but for its live part, so the lead allows this screen on made-up data. It stays not DONE until the live gates open.

## 1. Facts read

- `POST /properties/{id}/equipment-label-reads` answers a proposal (make, model, serial number, each `CLEAR`, `UNSURE` or nothing). It takes one JPEG or PNG, stores nothing, needs the media capture consent, and is off in every environment.
- "Add equipment" has two typed fields, model and serial number. The page of one item is read-only.
- `identifyEquipment` saves a model or a serial number as the homeowner's statement. No operation saves a maker.
- No read tells an app whether label reading is on.
- The mobile app has no label reading: its equipment form keeps a photo and has typed fields. There is no matching Claude prompt file; prompts end at Wave 2.

## 2. Decisions

Each is the recommended option, taken under the part-owner's standing instruction.

| # | Decision | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | When the photo is offered | A public setting, `PUBLIC_LABEL_PHOTO`, `off` unless a deployment says `on`, and refused in Production. It is switched on together with the server's own switch, and the deployment rules refuse it alone. If the server still answers "not available", the offer goes away and typing stays | Finding out by pressing, which advertises something that does not work; or a new operation of the API, which is more than one screen needs today |
| D-2 | Where | One panel, used by "Add equipment" and by a new form on the page of an item that lacks a model or a serial number. The typed fields are always on the page, under the panel | A page of its own, which puts typing a step away |
| D-2a | Where the panel lives | `components/label-photo/`, shared by both pages. The property screens keep their rule that no wording there speaks of photos (FIX-HO-003 AC-10): the panel keeps none, and says so | Loosening that scan |
| D-3 | The camera | The phone's own camera or photo picker, through a file field opened by a press. It needs no camera permission of the page, so `Permissions-Policy` stays closed | A live camera in the page, as in the diagnosis: more permission, and worse focus on small print |
| D-4 | Consent | The existing media capture consent, read when the panel opens. Without it no camera opens and nothing is sent; the person may allow it here or type | A consent of its own, which is a legal decision |
| D-5 | The photo sent | Drawn again on the phone at no more than 2,000 pixels on its longer side, as JPEG. That turns it upright, takes out its position and device data, makes it small enough for a slow connection (G-DIAG-013-1 option A) and lets a phone's own format through where the browser can open it | Sending the original |
| D-6 | What a read does | Shows the values beside the photo as suggestions. "Use these numbers" puts them in the fields; the person can still change them; only the form's own button saves. A field the label did not show keeps what was typed. **After review:** typed text is never replaced; the panel says before the press which field keeps its text, and clearing the field makes room. What an earlier photo filled in may be replaced by a later one | Filling the fields by itself |
| D-7 | The maker | Not shown, because nothing can save it (requirement, business rules) | Showing a value that is then lost |
| D-8 | Repeats | One press is one read, with a new key and `attempts: 1`. Leaving the page or pressing Cancel ends the wait. The photo and the suggestions are held in the page only and are gone when it closes | Keeping them for a return |
| D-9 | Words | Plain drafts that promise no accuracy. The consent card ends with "(Placeholder)": its wording waits for counsel. **After review:** the ready state and the consent card both say that an AI service reads the photo and that the AI company may keep it for up to 30 days, longer if its safety systems flag it (FD-14 statement 7 as amended on 2026-11-14), because a person who allowed photos earlier never sees the consent card | Stating what the consent means in law |
| D-10 | Client events | None new. The server already counts reads by outcome, and a failed call is already reported by its kind | Another count of the same thing |
| D-11 | A late answer | The focus moves only when it is in the panel or nowhere. A person who has gone on to a field stays there, and the change is announced | Moving the focus every time, which lost what was being typed |
| D-12 | After the form saved something | The panel goes back to its start, so it cannot say "Nothing is saved yet". That sentence stays away for the rest of the item after any try to save, also a failed one, because the server may have saved it although the reply was lost | A second text for each case |
| D-13 | An item that was added while one of its numbers could not be saved (a fault of FIX-HO-002, easier to meet with a second photo) | The form says so: "Finish adding: Furnace", what is saved, what is still to save; the item is in the list at once. The main button names what it saves; "Add a different item" leaves the item as it is and starts an empty form. The system and the type are locked until then. With no number to save, the press says what to do. The list takes the item from the answer that added it, not from a new read, which could fail as well and take the form away. An item whose reply was lost is asked for again with the same request, so it is answered, not added twice | Guessing from the numbers whether they belong to the same unit: one guess adds a double, the other overwrites the first unit |
| D-14 | A second save on the item's page before the item was read again | It uses the version the first save answered | The version on the page, which the server refuses as out of date |

## 3. States, each with typing under it

| State | What the person sees |
| --- | --- |
| Off (D-1) | Two typed fields and nothing about photos |
| Ready | "Take a photo of the label", "Choose a photo", how to hold the phone, who reads the photo and how long it may be kept |
| Consent missing or withdrawn | What it is for, "Allow photos", "Type the numbers instead" |
| Reading | The photo, "Reading the label", Cancel |
| Read in full or in part | The photo beside the values; what was not found; what to look at twice |
| Not readable, no numbers, wrong picture | What to try, another photo, typing |
| Picture refused, offline, failed, too many tries, no more today | What happened, one way on, typing |
| Not available | One line, once; the offer is gone |

## 4. Tests

Unit: the meaning of each answer, the size of the picture sent, one attempt, the setting. Component: every state, read as text. Browser, with the label read mocked and held to the contract: both pages from the photo to the saved value on the real API, an edited value saved as edited, consent refused, each failure, one request on a dropped connection, the setting off, axe, 390 and 320 pixels, text at 200%, dark. Each key rule is broken by hand once.

## 5. Open, not decided here

Real use waits for OD-W2-09, OD-W12-08, OD-W12-10, OD-W12-11 and the consent wording. **G-HO-023-1:** no operation takes a number away from an item, only replaces it. So a saved number stays when the person empties its field, and when the reply to a save was lost the page calls the number "still to save" although the item may have it. Saving it again is not without effect: it records the number once more, in place of the earlier entry. If another device saved something in between, the server refuses the first try, and the page then shows what is saved and which number a further press would replace. **G-HO-023-2:** the unfinished state is held by the page only. After leaving and coming back the item is in the list without a hint that a number is missing; its own page offers the missing numbers. If the reply to adding an item was lost, and the person leaves or reloads before trying again, the list shows the item, and adding it again adds a second one. The same happens without leaving: the reply to adding an item was lost, another type is tried and refused as out of date, and the person goes back to the first type; the list shows the first item by then. HEIC photos: a browser that cannot open them answers "choose a JPEG or PNG". No phone was tested.

## 6. Evidence

Run on 2026-12-26 on one machine. The answer of the label read was scripted in every test and held to the contract; no provider was asked.

- Homeowner app: 1,348 unit and component tests, lint, types. Browser (Chromium): 10 new tests; with the onboarding, dashboard, records and accessibility baseline specs of this app, 199 passed.
- Repository: format, secrets, conflicts, workspace rules and tests, contracts, browser bundles, architecture.
- Broken by hand, one at a time, each failing a named test: the size of the picture sent; the setting; its refusal in Production; "not available" shown as a failure; the unsure mark; the form offering a number the item has; the camera opening without the consent; the values filling the form by themselves; Cancel not ending the read; the consent not recorded; the deployment rule. The last test of a late answer did not catch a broken Cancel at first and was made stricter.
- One attempt is held twice: by this panel and by the mark in the contract (FIX-DIAG-013 D-24). Removing only one changes nothing a test can see; the browser test counts one request on a 503 and on a dropped connection.
- The pictures showed two faults no check had found, both fixed: the "look twice" note ran into the serial number, and with text at 200% the two columns broke the numbers up.
- After the review of #970 (D-6, D-9, D-11, D-12), 2026-12-26: 1,350 unit and component tests, and 14 browser tests, each run four times. Broken by hand, one at a time, each failing a named browser test: the server's refusal for a withdrawn consent sent back to the start; the permission still held after it; the panel not reset after a save, on each page; the focus moved while the person is in a field; typed text replaced; no announcement; a number from an earlier photo treated as typed; the panel restarted when the type of equipment changes. The withdrawn consent is refused by the real API, not by a script.
- After the second review (D-12, D-13), 2026-12-26: the typed path of D-13 was reproduced without a photo before it was corrected (`ho-002-onboarding.spec.ts`). Broken by hand, each failing a named browser test: an edited number replaced by the next photo; the sentence back after a second photo, on each page; the numbers as part of the item's identity; a saved number sent again; a saved number not corrected; another type written to the same item.
- After the third review (D-12 to D-14), 2026-12-26: each new browser test failed on the code before it. The test "once one number is saved…" had failed once in the review without a cause; it passed ten times in a row here, and the search for a cause found the fault of D-14, which a slow new read brings out every time. Broken by hand, each failing a named browser test: the old version; the sentence after a failed try, on each page; the two locked fields; the item missing in the list; the silent press; "Add a different item" keeping the old item; the lost reply asked anew; the focus after it; the system shown for the unfinished item.
- After the fourth review, 2026-12-26: a field says "Replaces …" when a press would replace a saved number; after a refusal as out of date the saved numbers come from the new read; after a failed save the focus goes to the save button when it would be lost. The plan claimed that dropping the sentence after a failed try was broken by hand on each page. On "Add equipment" no test covered the case it is for, a lost reply to adding the item; that test exists now and fails without the line. Broken by hand as well: the note and its tie to the field, the new read, the focus on each page.
- Not tested: a real phone, its camera, a HEIC photo, Safari, a screen reader, a slow connection, a real label or provider. At 200% text the buttons of this app break long words on a phone; that is the shared button style.
- `main` merged in, 2026-12-28. "Add equipment" keeps both sides: the archived-home page and the kinds that fit the system (`main`), and the unfinished item with its saved numbers (this change). The unfinished item takes the place of `main`'s signature of the four fields: it does what that did, a repeated press adds nothing twice, and also when a number was corrected in between. Its type is the one that was sent, not one chosen before for another system. An archived home shows neither the form for missing numbers nor the photo. The two draft notes and the Production setting are in the release gate register (RG-19, RG-12).
- After the approval of #970, 2026-12-28, no rule changed: "Correct model and serial number" is offered on an item's page only once a number is recorded; before that the page's own form adds the first one. Three rules had no test of their own and now have one: a number corrected after a lost reply, and a request that never arrived while the home changed elsewhere, both add one item ("Add equipment"); a save refused because the home changed elsewhere is saved by the next press (an item's page). Each rule was broken by hand once and its test failed. The setting's `off` when nobody sets it has a unit test, and its refusal in Production is in the release gate register (RG-12).
- The limits of a day (FIX-DIAG-013 step 5), 2026-12-28: a full day says "No more photos today" and offers typing, not another photo. When the server cannot count reads, the page says that the photo could not be read this time. Both are in the browser test of failed reads, which also checks that the typed number stays and that one request was sent.
- Status: built, **not DONE** (section 5).

## Dated note (2026-12-30): the panel moves the focus before the new state is painted

The panel of the label moved the focus to its new heading only after the page had been painted, as the one of the technician app did (dated note in the plan of FIX-TECH-023). A person who tapped a field in between lost it. The focus now moves together with the change, and never away from a field the person has gone on to; the change is then announced, as before.

## Dated note (2026-12-31): the keyboard alone, and a server that never answers

- **Keyboard.** The pages were checked with axe and for where the focus goes, but no test had walked the whole way without a mouse. "AC-5 with the keyboard alone" does: from the first Tab on the page over the permission, back up out of the form, the photo, the found numbers, a correction and the saved item. At every stop the focus has to be visible. It found no fault. Broken by hand: without the focus ring it fails.
- **Time.** The hard condition of the requirement asks for one request "when it times out"; only a dropped connection and a 503 were counted. "AC-4: a read that never answers" now lets the 15 seconds pass and counts one request. Broken by hand: it fails when both the panel's single attempt and the mark in the contract are gone; removing one of them changes nothing, as section 6 says.
- **Boxes.** Boxes 1 to 4 are ticked, on a scripted read. Box 5 stays open for one thing: nobody has listened to the panel with a screen reader. The panel is switched off on Staging, so that has to be done on a local build with the scripted answer.
