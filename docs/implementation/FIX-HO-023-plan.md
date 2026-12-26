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
| D-1 | When the photo is offered | A public setting, `PUBLIC_LABEL_PHOTO`, `off` unless a deployment says `on`, and refused in Production. It is switched on together with the server's own switch. If the server still answers "not available", the offer goes away and typing stays | Finding out by pressing, which advertises something that does not work; or a new operation of the API, which is more than one screen needs today |
| D-2 | Where | One panel, used by "Add equipment" and by a new form on the page of an item that lacks a model or a serial number. The typed fields are always on the page, under the panel | A page of its own, which puts typing a step away |
| D-2a | Where the panel lives | `components/label-photo/`, shared by both pages. The property screens keep their rule that no wording there speaks of photos (FIX-HO-003 AC-10): the panel keeps none, and says so | Loosening that scan |
| D-3 | The camera | The phone's own camera or photo picker, through a file field opened by a press. It needs no camera permission of the page, so `Permissions-Policy` stays closed | A live camera in the page, as in the diagnosis: more permission, and worse focus on small print |
| D-4 | Consent | The existing media capture consent, read when the panel opens. Without it no camera opens and nothing is sent; the person may allow it here or type | A consent of its own, which is a legal decision |
| D-5 | The photo sent | Drawn again on the phone at no more than 2,000 pixels on its longer side, as JPEG. That turns it upright, takes out its position and device data, makes it small enough for a slow connection (G-DIAG-013-1 option A) and lets a phone's own format through where the browser can open it | Sending the original |
| D-6 | What a read does | Shows the values beside the photo as suggestions. "Use these numbers" puts them in the fields; the person can still change them; only the form's own button saves. A field the label did not show keeps what was typed | Filling the fields by itself |
| D-7 | The maker | Not shown, because nothing can save it (requirement, business rules) | Showing a value that is then lost |
| D-8 | Repeats | One press is one read, with a new key and `attempts: 1`. Leaving the page or pressing Cancel ends the wait. The photo and the suggestions are held in the page only and are gone when it closes | Keeping them for a return |
| D-9 | Words | Plain drafts that promise no accuracy. The consent card ends with "(Placeholder)": its wording waits for counsel | Stating what the consent means in law |
| D-10 | Client events | None new. The server already counts reads by outcome, and a failed call is already reported by its kind | Another count of the same thing |

## 3. States, each with typing under it

| State | What the person sees |
| --- | --- |
| Off (D-1) | Two typed fields and nothing about photos |
| Ready | "Take a photo of the label", "Choose a photo", how to hold the phone |
| Consent missing or withdrawn | What it is for, "Allow photos", "Type the numbers instead" |
| Reading | The photo, "Reading the label", Cancel |
| Read in full or in part | The photo beside the values; what was not found; what to look at twice |
| Not readable, no numbers, wrong picture | What to try, another photo, typing |
| Picture refused, offline, failed, too many tries | What happened, one way on, typing |
| Not available | One line, once; the offer is gone |

## 4. Tests

Unit: the meaning of each answer, the size of the picture sent, one attempt, the setting. Component: every state, read as text. Browser, with the label read mocked and held to the contract: both pages from the photo to the saved value on the real API, an edited value saved as edited, consent refused, each failure, one request on a dropped connection, the setting off, axe, 390 and 320 pixels, text at 200%, dark. Each key rule is broken by hand once.

## 5. Open, not decided here

Real use waits for OD-W2-09, OD-W12-08, OD-W12-10, OD-W12-11 and the consent wording. HEIC photos: a browser that cannot open them answers "choose a JPEG or PNG". No phone was tested.
