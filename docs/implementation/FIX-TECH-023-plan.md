# FIX-TECH-023 - Implementation Plan (photograph a part label instead of typing it)

**Requirement:** `docs/requirements/wave-12/FIX-TECH-023.md` (Wave 12, sequence 03, P1, technician app). **Review tier:** STANDARD; the server's rules (FIX-DIAG-013) do not change.
**Branch:** `req/FIX-TECH-023-label-photo`, from `main`.
**Why now:** the server read (FIX-DIAG-013) and the homeowner's screen (FIX-HO-023) are built, so this screen can be built on made-up answers. FIX-DIAG-013 is not DONE, so this requirement stays IN PROGRESS and is switched off everywhere.

## 1. Facts read

- `POST /technician/work-orders/{id}/equipment-label-reads` (`readEquipmentLabelAsTechnician`) answers a proposal: make, model and serial number, each `CLEAR`, `UNSURE` or nothing. Only the assigned technician may ask, and only when the homeowner has allowed photos. It writes an audit row and what the read cost, and no value.
- The parts screen (FIX-TECH-011) has three typed, optional fields for exactly these values, shown when the server says that a part may be recorded. The record command is not changed.
- Home Intelligence learns the values from the recorded part (FIX-SVC-008), so it never sees the read.
- The API reads no photo of a technician outside Development (OD-W12-04).

## 2. Decisions

Each is the recommended option, taken under the part-owner's standing instruction.

| # | Decision | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | When it is offered | A public setting, `PUBLIC_LABEL_PHOTO`, `off` unless a deployment says `on`. Outside Development the app answers every page with an error while it is on (the setting is checked on each request, not at the start), and the deployment rules refuse it there and without a label reader | Finding out by pressing, which advertises something that does not work |
| D-2 | Where | A panel at the top of "Optional details" on the parts form, above the three fields. The fields stay typed fields | A page of its own, which puts typing a step away |
| D-3 | The camera and the photo sent | The phone's own camera or picker, opened by a press. The photo is drawn again at no more than 2,000 pixels on its longer side, as JPEG: that takes out its position and device data and makes it small | A live camera in the page; sending the original |
| D-4 | What a read does | It fills the empty fields at once, as the requirement says, and shows the photo beside what it found. Typed or corrected text is never replaced, nor the field the person is in. A value from an earlier photo gives way to a later one until the technician changes it, also when they put it back. What was unsure or missing is said | Asking for a press before the fields are filled, as the homeowner's screen does: one more step for a person at work, who checks the fields anyway before recording |
| D-5 | Repeats | One press is one read, with a new key and `{ attempts: 1 }`. The signed-in person is read again right before the photo goes out. Cancel, leaving, recording and a change of person end the wait, and a late answer is not used | A repeat by itself: each is a second paid read |
| D-6 | Offline | The panel says that it needs a connection, and its buttons are off. Nothing waits in the offline queue, and nothing is sent when the connection is back | Keeping the photo for later |
| D-7 | Consent and refusal | The consent is the homeowner's, so the panel only says "The homeowner has not allowed photos. Type the numbers." When label reading is not available, or the technician may not use it, the offer goes away | Asking the technician for a consent that is not theirs |
| D-8 | The photo | In the page's memory only. It is not evidence, and the panel says so | Adding it to the job's evidence |
| D-9 | Shared code | `picture.ts` is the homeowner's file with its tests, copied: the apps may not import each other | A new shared package for one small file |
| D-10 | Client events and words | No new event; the server counts reads by outcome. The panel says that an AI service reads the photo and how long the AI company may keep it (FD-14 statement 7 as amended). That text ends with "(Placeholder)": it waits for counsel | Another count of the same thing |
| D-11 | The focus | It goes to the heading of the new state only from inside the panel, and the page scrolls only when what had the focus was on the screen. Otherwise a live text says what happened. The homeowner's panel (FIX-HO-023) does the same since this change | Moving the focus whenever no field has it: it pulled back a page that had been scrolled on |

## 3. States, each with typing under it

| State | What the technician sees |
| --- | --- |
| Off (D-1) | The three typed fields and nothing about photos |
| Ready | "Photograph the label", "Choose a photo", who reads the photo |
| Reading | The photo, "Reading the label", Cancel. The form can be used |
| Read in full or in part | The photo, each value and where the form stands beside it, what to look at twice, another photo |
| Not readable, nothing found, wrong picture, failed, lost connection | What happened, one way on, typing |
| Too many tries, no more today, not allowed by the homeowner | What happened and typing, no other photo |
| Offline | The buttons are off, and why |
| Not available | One line; the offer is gone until the form starts again |

## 4. Tests

Unit: the meaning of each answer, one attempt, the person read again, what is filled and what is kept, the setting. Component: every state, read as text. Source scans: no storage, queue, evidence or log; one send. Browser, on the real API with only the read scripted and held to the contract (`tests/e2e/src/specs/tech-023-label-photo.spec.ts`).

| Acceptance criterion | Test |
| --- | --- |
| 1. A part recorded with three identifiers from a photo, without typing them | Browser: "AC-1, AC-2" |
| 2. The fact holds the values as saved, not as read | Browser: "AC-2 from the photo to the home" (read, corrected, saved, and the home's own record of the furnace holds the saved values and none of those that were read). Beside it, `label-read.integration.test.ts`: a read writes only its audit row and its cost; `vs-008-twin-learning.integration.test.ts`, test 6: each fact equals what the job recorded |
| 3. Offline, refused, failed and "not available" leave a working form | Browser: "AC-3" (three tests) and "offline" |
| 4. A technician not assigned is refused | `label-read.integration.test.ts`: "only the assigned technician the work order", "a technician whose assignment has ended is refused" |

## 5. Open, not decided here

- Real use waits for FIX-DIAG-013, OD-W2-09, OD-W12-04 (counsel: a technician's photo in a customer's home), OD-W12-10 and the wording of D-10.
- **G-TECH-023-1.** With text at 200% on a phone, the app's header runs past the edge of the page and the labels of the bottom bar overlap. That is on every screen of this app and was so before. The panel itself fits. **Closed 2026-12-29:** the header and the bar by #1202; the raised button, long titles and the build number by the pull request that adds this line.
- One failed read empties the form, against the rule that a failed read keeps what was typed: the session was renewed while the photo was being sent and the server could not say who is signed in now. The typed text may then belong to somebody else, so the screen starts over, as it does for every send of this app.
- After a part was recorded the form starts again, so the offer comes back also when label reading was "not available" before. One more press then says so again.
- Applying the manifests adds one variable (`off`) to `technician-web`. Until then the check of the live settings reports the difference.

## 6. Evidence

Run on 2026-12-29 on one machine, with `PUBLIC_LABEL_PHOTO` on in the browser tests. The answer of the label read was scripted in every test; no provider was asked.

- Technician app: 1,815 unit, component and source tests, lint, types. Deployment rules and release gates: 691 tests. Architecture, workspace rules, secrets, conflicts.
- Browser (Chromium): 15 new tests, and 3 more for the homeowner's panel; with the parts, "Fitted to" and accessibility baseline specs of this app, 142 passed.
- Broken by hand, one at a time, each failing a named test: two attempts instead of one; typed text replaced; the field in use filled; the answer for another person used; a cancelled read still sent; the photo kept in the browser's storage; the setting accepted outside Development; Cancel not ending the read; the focus moved as before the review; the page scrolled to the heading whenever the focus moves (browser, both panels).
- The browser tests showed two faults, both fixed: with text at 200% the "Optional details" group left the page (also without the panel), and words ran out of the panel's buttons.
- The review showed two faults that this app and the homeowner's panel had in common, both fixed (D-11): a new state was not told when its heading already had the focus, and an answer pulled back a page that had been scrolled on.
- Not tested: a real phone, its camera, a HEIC photo, Safari, a screen reader, a slow connection, a real label or provider.
- Status: built, **not DONE** (section 5).

## Dated note (2026-12-30): the panel moves the focus before the new state is painted

The panel of the label noted where the focus was when its state changed, and moved it to the new heading only after the page had been painted. On a slow device a technician who tapped a field in between lost it to the heading, and what they typed went nowhere. The focus now moves together with the change, and never away from a field the person has gone on to; the change is then announced, as before. A browser test taps the field at that moment: without the change it fails every time.

## Dated note (2026-12-31): the four boxes, the keyboard alone, and a server that never answers

- All four acceptance boxes are ticked, on a scripted read. The requirement stays IN PROGRESS, because FIX-DIAG-013, a dependency, is not DONE.
- "AC-1 with the keyboard alone": from the empty form over the photo and a correction to the recorded part, without mouse or touch, and with a visible focus at every stop. It found no fault. Broken by hand: without the focus ring it fails. Nobody has listened to this panel with a screen reader; the requirement has no box for it, and it belongs to the open list of section 6.
- "AC-3: a read that never answers": the requirement asks for one request "when it times out"; until now only a unit test said so. The browser test lets the 15 seconds pass and counts one. Broken by hand as in the plan of FIX-HO-023.
