# FIXORA
# Founder Decisions Needed for Wave 12

**Status:** OPEN. Drafted 2026-12-23. OD-W12-01, 02, 03 and 07 are adopted at the recommended option under the owner's standing rule; the owner may change any of them. The others are the owner's or counsel's, but for G-DIAG-013-1, which is engineering's.
**Rule:** nothing here invents a founder, legal or commercial value or chooses a vendor. Each open entry keeps its fail-closed placeholder until it is decided.

## 1. What the owner must decide, and when

| When | Decision | Blocks |
| --- | --- | --- |
| Before the first real label is read | OD-W12-08 (spend), OD-W12-11 (reads per person) | Naming a provider for label reading |
| Before anybody may use voice | The wording of OD-W12-06 (with counsel). Its rule was decided on 2026-12-28, which is what FIX-ID-010 needs | The `live:` entries of FIX-PLAT-012, FIX-TECH-024 and FIX-HO-024, not FIX-ID-010 |
| Before a real speech vendor is connected | OD-W12-05 (vendor), OD-W12-08 (spend), OD-W12-09 (languages) | FIX-PLAT-012 Part 2 |
| Before real users | OD-W12-04 (technicians' photos, with counsel), OD-W12-10 (accuracy); the provider terms of OD-W2-09 | Switching either feature on |

Nothing here blocks the start of label reading (FIX-DIAG-013).

## 2. Register

### OD-W12-01 Where the wave stands and its order

- **Kind.** Adopted 2026-12-23.
- **Background.** The owner asked for both features to be planned and scheduled, and did not name a wave. Adopted: after the pilot rows in priority, label reading first, technicians before homeowners for voice.
- **Options.** (A) A new Wave 12 that never holds the pilot. (B) Rows inside Waves 5 to 9, which would reopen their exits. (C) Before the paid pilot.
- **Engineering recommendation.** A.
- **Placeholder (fails closed).** Nothing; the owner may change it.

### OD-W12-02 What reads the label

- **Kind.** Adopted 2026-12-23.
- **Background.** The approved AI provider (ADR-0016) already reads images for diagnosis, merged switched off.
- **Options.** (A) The approved AI provider. (B) Recognition on the phone, with no photo sent, at the cost of accuracy on worn labels to be measured. (C) A new specialist vendor.
- **Engineering recommendation.** A, measured on synthetic labels; B is the fallback if the results or the terms disappoint.
- **Placeholder (fails closed).** The port runs on a fake only.

### OD-W12-03 Is the label photo kept

- **Kind.** Adopted 2026-12-23.
- **Background.** The photo is needed only to fill the form; the saved values are the record.
- **Options.** (A) Deleted after the read. (B) Kept with the home record as proof, which needs a retention class.
- **Engineering recommendation.** A: the smallest amount of data; a technician can still add a photo as evidence.
- **Placeholder (fails closed).** The photo is not stored.

### OD-W12-04 Whose consent covers a technician's photo of a label in a customer's home

- **Kind.** Must ask, with counsel.
- **Background.** The photo would go to an AI vendor, and FD-14 was written for the homeowner's own media.
- **Options.** (A) Require the homeowner's media capture consent. (B) Treat a label close-up as job data, disclosed in the terms. (C) Do not send technicians' photos to a vendor.
- **Engineering recommendation.** A until counsel answers.
- **Placeholder (fails closed).** Technician label reading runs on synthetic photos only.

### OD-W12-05 The speech vendor

- **Kind.** Must ask: vendor, spend, privacy.
- **Background.** No speech vendor was ever chosen (OD-W2-01 chose the diagnosis provider only).
- **Options.** (A) A contracted speech vendor behind the port, chosen on the criteria of OD-W2-01 (retention of at most 30 days, never training, US processing, a deletion route, a price Fixora can model) after a short trial on synthetic speech, with its own ADR. (B) The browser's built-in speech recognition, which may send audio to the browser's maker with no contract with Fixora. (C) No microphone button: people use the microphone key of their phone's keyboard.
- **Engineering recommendation.** A. C costs nothing and needs no build, so it can serve until then; it has not been tested on Fixora's forms.
- **Placeholder (fails closed).** The port runs on a fake; no microphone button is offered.

### OD-W12-06 The consent for voice input

**Founder direction 2026-12-28** (`docs/01-business/founder-decisions/founder-direction-2026-12-28-business-policies.md`). **Option A at rule level:** voice input needs a separate, explicit, revocable consent, and a way without voice stays. Counsel's wording is open, so the consent still cannot be granted and voice stays off (C-17).

**What is decided and what is open (2026-12-29).** The rule is decided, and FIX-ID-010 needs only the rule: it builds the consent and leaves it closed. The wording is open, with the questions on bystanders' voices and biometrics. It gates the `live:` entries of the later rows.

- **Kind.** Must ask, with counsel.
- **Background.** `audio_narration` was written for the diagnosis video, and technicians have no voice consent.
- **Options.** (A) A new, separate consent for voice input, for homeowners and technicians. (B) Widen `audio_narration` to cover dictation, with a matching technician consent.
- **Engineering recommendation.** A: each consent keeps one purpose. Counsel is asked about bystanders' voices and the biometric question already in the counsel brief.
- **Placeholder (fails closed).** The consent cannot be granted, so voice input is not offered.

### OD-W12-07 Are recordings kept

- **Kind.** Adopted 2026-12-23.
- **Background.** The recording is needed only to produce the text the person then checks.
- **Options.** (A) Deleted once the text is returned. (B) Kept for quality checks, which needs a consent and a retention class.
- **Engineering recommendation.** A.
- **Placeholder (fails closed).** No recording is stored.

### OD-W12-08 Spend limits for label reading and speech

- **Kind.** Must ask: spend.
- **Background.** The $50 monthly AI ceiling (OD-W2-12) was set for diagnosis.
- **Added 2026-12-28 (FIX-DIAG-013 step 5).** A limit for one day stands beside the month's, so one bad day cannot use a month's money. It needs a value too. Until then tests use 1 US dollar and 25 reads a day in all (Placeholder), and Production does not start without decided values.
- **Options.** (A) Share that ceiling. (B) A separate ceiling for each use.
- **Engineering recommendation.** None: a value is the owner's.
- **Placeholder (fails closed).** No real provider call outside an approved trial.

### OD-W12-09 Languages for voice input

- **Kind.** Must ask, before Lane B Part 2.
- **Background.** The vendor trial must test the languages people will speak.
- **Options.** (A) English. (B) English and Spanish.
- **Engineering recommendation.** None: a market choice.
- **Placeholder (fails closed).** English only, in tests.

### OD-W12-10 How accurate is good enough for real users

- **Kind.** Must ask, after the trials.
- **Background.** Each trial records results per field.
- **Options.** (A) The owner sets the bar from the measured results. (B) No bar, relying on the person's check.
- **Engineering recommendation.** A.
- **Placeholder (fails closed).** Not switched on for real users.

### OD-W12-11 How many labels one person may read in a given time

- **Kind.** Must ask, before a real provider is switched on (raised by FIX-DIAG-013 step 3, 2026-12-25).
- **Background.** Each read costs money. The month's limit (OD-W12-08) stops the total; a limit per person stops one account from using it all. The two values are configuration without a default.
- **Added 2026-12-28 (FIX-DIAG-013 step 5).** Reads are also counted for a day, for one person and for one home. Until somebody decides, tests use 5 for a person and 10 for a home (Placeholder), and Production does not start without decided values.
- **How the limits work together (2026-12-28).** The placeholder of one US dollar a day covers only about 14 reads at the highest cost of one. Three accounts with 5 reads each could then use up the day for everybody. The day's money and the reads per person are decided together. The API does not start when one person may have as many reads as everybody together.
- **Options.** (A) A number of reads and a window, set by the owner after the first trial. (B) The same, set before it.
- **Engineering recommendation.** B: a number is needed before the first real read, and it can be changed later.
- **Placeholder (fails closed).** With a provider named and no number, `fixora-api` does not start.

### G-DIAG-013-1 A photo sent over a slow connection (engineering, not the owner's)

- **Background.** A request has 10 seconds in all, and the provider may take 6 of them. The upload counts too. A photo of 5,000,000 bytes on a slow connection can use most of the time, and the read then fails after the provider was called and counted.
- **Options.** (A) The apps make the photo smaller before they send it (FIX-HO-023, FIX-TECH-023). (B) This route gets a longer deadline. (C) No provider call starts when too little time is left.
- **Engineering recommendation.** A and C. No number is chosen here: how long a real read takes is not measured yet.
- **Placeholder.** Label reading is off. To be settled before a real person uses it.
