# B-17 Photo size and video total of a case: plan

Tier HIGH (what a homeowner may send). Built 2027-01-01. It builds only what the owner decided on 2026-11-08 (OD-W2-02, round 8): "3 video clips of at most 60 seconds and 500 MB in all; 10 photos of at most 15 MB each". No migration, no breaking contract change, no new wording.

## What was missing

The limits were one flat set (`FIX-VS-002-plan.md`, 9.3, item 1). A photo could be as large as a video, and each video of a case could be 500 MB.

## What is built

| Rule | Where |
|---|---|
| A photo (`image/*`) is at most `maxPhotoSizeBytes` | `requestMediaUpload` refuses it |
| All videos of a case together are at most `maxSizeBytes` | `requestMediaUpload` refuses the one that no longer fits |

- **What counts as a video of the case:** the same uploads as the limit on their number. One that was asked for and never sent holds its room until the person gives it up, without a time limit, or until it is rejected; photos and what Fixora makes from a video hold none.
- **Two requests at the same time:** both read the case under its version and save with it, so one of them is refused. The same rule protects the number of files.
- **A case that holds more than 500 MB of videos already** keeps them all. It only gets no further video.
- **The worker does not ask the photo limit.** A photo accepted before the setting would be rejected in a case that is already sent, where nobody can replace it. The worker keeps the general limit.
- **The refusal** is the existing `DIAGNOSIS_MEDIA_LIMIT_EXCEEDED`. Its `details.limit` now says which limit it was: `TYPE`, `SIZE`, `COUNT` or `VIDEO_TOTAL`; `details` is open in the contract. The homeowner reads the two sentences that the page already has for a file that is too large or of a kind that is not accepted, and "There is no room for this file." for the number of files and the total of the videos.

## The settings

- **New:** `DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES`, `15728640` (15 MiB, a little above 15 MB, as the 500 MB is), for `fixora-api` in each manifest. **Nobody applied it.**
- **Optional.** While it is not set, a photo has the general limit as before, so this release starts with the settings that are live today. It is refused alone, and above the general limit.
- **The video total has no setting of its own.** The decision names one number, 500 MB for all videos, and `DIAGNOSIS_MEDIA_MAX_SIZE_BYTES` already holds it. No size was decided for a single video. So the total holds as soon as this release runs.

## Not built, because it is not decided or belongs elsewhere

- At most 3 videos and 10 photos, each counted apart: still 13 files of either kind (`FIX-VS-002-plan.md`, 9.1).
- The audio format and count (9.3, items 2 and 4).
- The page that takes the file knows one size only, from the unchanged contract. A photo above 15 MB is refused after it was chosen, by the server.

## Proof

`settings.test.ts`, `application.integration.test.ts` (also two requests at once), `media-processing.integration.test.ts`, the API's `config` suite, the homeowner's `flow.test.ts`, and `scripts/railway/manifest.test.mjs`.

## Note for the landing

`fix/config-findings-name-the-setting-clean` changes the same functions. Its form wins: a `ConfigError` with one finding for each setting.
- **AI worker:** nothing of this change is left there. Its keys stay the four.
- **API:** the photo size alone, and a photo size above the general limit, each need a finding that names `DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES`, with a test. Its `catch` names the list of types only, which would then be wrong.
