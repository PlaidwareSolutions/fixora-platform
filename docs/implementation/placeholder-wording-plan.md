# Placeholder wording: drafts that read like the finished product (plan)

**Decision:** `docs/01-business/founder-decisions/owner-decision-2026-12-26-placeholder-wording.md`.
**Part:** the server's wording, the staff, manager and contractor apps, the release gate register and the repository test. The homeowner and technician apps are on branches of their own.

## 1. What does not change

- `release_status: 'NOT_FOR_RELEASE'`, the four `assertRelease...Wording` or `...Questions` checks, `assertReleaseSettings`, `assertReleaseMediaLimits` and the refusal of a Production composition.
- Question keys, set ids, routes, response shapes and the generated client. The `version` of each set moves from 0 to 1, because its words changed.
- Which outcome a case gets, who is told, and what a screen offers. No behaviour is built here.

## 2. The mark

`domains/diagnosis-ai/src/domain/value-objects/placeholder-mark.ts` holds "(Placeholder)" and `draft(text)`. The server's sentences carry it, so the apps add none of their own. On the progress card the step's sentence carries it and the safety notice beside it leaves it out.

## 3. Old text and new draft

"P:" stands for "PLACEHOLDER (not for release): ". Every old text of the first four tables ended with "The real wording is supplied by ..." and decision numbers.

### Safety (old text, what the system does, new draft)

| Where | Old text | What the system does | New draft |
| --- | --- | --- | --- |
| Safety question 1 | P: placeholder safety question 1 | Saves yes or no. No effect: the check reads only how many answers there are, nobody is alerted, and the reviewer does not see it (G-HO-004-1) | If there is danger right now, leave the home first, then call 911 or the gas company. Fixora is not an emergency service. Have you read and understood this? |
| Safety question 2 | P: placeholder safety question 2 | The same | Your answers here are saved with your case. Nobody is alerted by them, and they do not tell you that your home is safe. Have you read and understood this? (Placeholder) |
| Outcome `allow` | P: the safety check allowed this case to continue | The case goes on. Nothing about the home was judged | You can go on with your case. This does not mean that your home is safe. If something feels unsafe, leave the home and call 911 or the gas company. Fixora is not an emergency service. (Placeholder) |
| Outcome `review` (today's normal outcome) | P: the safety check asked for a person to review this case | The case goes on, and no result is shown before a person has reviewed it | A person needs to review your case before any result is shown. Nobody has been sent to your home. If something feels unsafe, leave the home and call 911 or the gas company. Fixora is not an emergency service. (Placeholder) |
| Outcome `deny`, and a stopped case | P: the safety check did not allow this case to continue | The case stops. Nobody is called. The technician's brief shows the same sentence | We cannot continue an online assessment for this problem. If there is danger, leave the home and call 911 or the gas company. Fixora has not called anyone for you. (Placeholder) |
| Safety instruction of a result | P: the standing safety instruction for this result | Shown with every result, also to the technician | If something feels unsafe, stop, leave the home and call 911 or the gas company. Fixora is not an emergency service. (Placeholder) |

### Intake and capture

| Where | Old text | New draft |
| --- | --- | --- |
| Question 1 | P: placeholder question 1, describe the issue | What is the problem? Tell us what you see, hear or smell, and when it started. |
| Question 2 | P: placeholder question 2, a yes or no question | Has this happened before? |
| Question 3 | P: placeholder question 3, an optional note | Is there anything else we should know, such as the make or age of the equipment? (Placeholder) |
| Consent, photos and video | P: the purpose of the media capture consent | We use your photos and video to look into this problem and prepare your result. A person and automated analysis may look at them. |
| Consent, narration | P: the purpose of the audio narration consent | We use your recording to write down what you say, so that it can be read with your photos and video. The final wording of both choices is being prepared. (Placeholder) |
| People in the picture | P: the people-in-frame guidance and the permission confirmation | I will film the problem and not people. If somebody can be seen or heard, I have asked them and they agree. (Placeholder) |
| Declined | P: what a homeowner who declines media capture is told | That is fine. No photos or video will be taken. You can change your mind below. (Placeholder) |
| No files | P: what a homeowner confirms before sending a case with no photos or video | You are sending this case with no photos or video. There is less for us to look at, and we may ask you for more. (Placeholder) |
| Tip `framing` | P: capture guidance prompt framing | Start with the whole item in the picture, then move closer to the problem. |
| Tip `steady_hold` | P: capture guidance prompt steady_hold | Hold the camera still on each part. |
| Tip `slow_pan` | P: capture guidance prompt slow_pan | Move slowly from one side to the other. |
| Tip `context` | P: capture guidance prompt context | Show what is around it. Keep a safe distance, and do not open or touch anything to film it. (Placeholder) |

### Progress (old title: "P: the title of the step ..."; each new sentence ends with "(Placeholder)")

| Step | Old text | New title | New sentence |
| --- | --- | --- | --- |
| `NOT_SENT` | P: this case has not been sent yet | Not sent yet | You have not sent this case yet. Send it when you are ready. |
| `MORE_EVIDENCE` | P: more evidence was asked for on this case | We need a little more | Please add more photos or video, then send your case again. |
| `RECEIVED` | P: this case was received | We have your case | Your case has arrived. You can follow its progress here. |
| `PROCESSING` | P: the files of this case are being prepared | Preparing your files | The files you sent are being prepared. |
| `ANALYSING` | P: this case is being analysed | Looking into your case | Your case is being analysed. |
| `WAITING_FOR_PERSON` | P: this case is waiting for a person to review it | Waiting for a person | Your case is waiting for a person on our team to review it. |
| `WITH_A_PERSON` | P: a person is reviewing this case | A person is looking at your case | A person on our team is reviewing what you sent. |
| `PREPARING_RESULT` | P: a result for this case is being prepared | Preparing your result | Your result is being prepared. |
| `READY` | P: a result for this case is ready | Your result is ready | You can open your result now. |
| `STOPPED` | P: this case was stopped | This case was stopped | This case will not continue online. You can contact support from this page. |
| `CANCELLED` | P: this case was cancelled | This case was cancelled | Nothing more will happen with this case. |
| Waiting long | P: this case has waited longer than expected and can be sent to support | | This is taking longer than we expected. You can ask support about it. (no mark: same card) |

### Result

| Where | Old text | New draft |
| --- | --- | --- |
| Label | P: this result is preliminary and is not a technician-confirmed scope | This is a preliminary result. A technician has not confirmed it. |
| Summary with no text of its own | P: the summary of this preliminary result | We have a result for this case. Its full description is not ready yet. |
| Confidence | P: how sure this preliminary result is | This result comes only from what was sent to us, so it may be incomplete or wrong. |
| What is not known | P: what this preliminary result does not know | Nobody has seen the home in person for this result. Anything that was not sent to us is not part of it. (Placeholder) |
| Next step | P: the next step for this result | Read the result, and contact support if something does not look right. |
| Booking | P: booking a professional is not available yet | If a visit can be booked for this result, you will see it here. |
| Reviewed | P: a person reviewed this result | A person on our team reviewed this result. |

### Other server text

| Where | Old text | New draft |
| --- | --- | --- |
| Foot of a test marketing email | Interim wording, not for production (OD-W9-22). To stop marketing messages, open this link: | To stop marketing messages, open the link below. (Placeholder) |
| Error `GROWTH_SEGMENT_ATTRIBUTE_GATED` | The segment uses an attribute that is not permitted until counsel answers. | The segment uses an attribute that is not permitted until the legal review is done. |

Terms, waitlist, privacy, completion, sign-off, price and payment sentences are not served by the server: they are texts of the homeowner and technician apps, and belong to those branches. The server stores only their version labels, which this work does not change.

### Staff, manager and contractor apps

| Where | Old text | New text |
| --- | --- | --- |
| Every page, both staff apps | Test version: (not for / do not use with) real data, with a paragraph about rule R-1 | Gone from the pages. "Test version: do not use with real data." on the sign-in page and under "About this app" at the foot |
| Refused or restricted | Who to contact: a placeholder, not for release. | If you do not know who your administrator is, ask the person who invited you. (Placeholder) |
| Second sign-in step | ... who you are (support path). Who to contact: a placeholder, not for release. | ... who you are. (Placeholder) |
| Management home, nothing to show | No management screens are available yet. (Placeholder text, not for release.) | There is nothing here for your role yet. Ask another administrator if you should see more. |
| Markets | ... that is not built yet, and which markets open is the founder's decision (OD-W8-09). | ... that is not available yet, and the owner decides which markets open. |
| Markets | ... can point at a person (OD-W8-11). | ... can point at a person. |
| Open a region | ... the founder's launch decision (FD-01). | ... the owner's launch decision. |
| AI, provider | ... that is a founder decision with its own architecture record. | ... the owner decides that separately. |
| AI, refused provider change | Changing the AI provider is a founder decision with its own architecture record, and is not made here. | The owner decides the AI provider separately; that change is not made here. |
| Campaigns | ... until counsel answers ... | ... until the legal review is done ... |
| Campaigns, kind and criteria | ... the founder has decided; ... on the founder's list ...; ... is not decided | ... there is today; (left out); ... is not available |
| Policy value, wrong reference | ... joined by hyphens, for example FD-09. | ... joined by hyphens. |
| Claims and complaints | (the placeholder rule ...) | Left out; the rule itself stays in the sentence |
| Background check | No provider is chosen yet (OD-W3-04), so ... | No provider is chosen yet, so ... |
| Contractor, service areas | The trade list has not been set up yet (reference OD-W2-03), so ... | The trade list has not been set up yet, so ... |

**Kept on purpose.** A policy value that waits for a decision shows the reference an administrator typed: it is the record a second person approves, not our wording. "Only the scripted test partner exists: create no real partner" stays: it warns staff off real use. The sign-in token field exists in local development only.

## 4. The release gates

`(Placeholder)` and "test version" become words the check looks for, so a new draft that nobody registered blocks it. The register follows the changed lines, and the lines that had drifted on `main` before this work. RG-10, RG-11 and RG-26 stay open; a test runs the check on the real repository and fails if one of them loses its find.

## 5. The repository test

`tests/architecture/src/suite/visible-wording.test.ts` reads every text of the five apps and the shared staff screens, the server's wording files and every server error message. Limits: a text put together from single words, or stored in the database, is not seen.

## 6. Found on the way

G-HO-004-1 (section 3, safety): registered in `docs/execution/wave-2/founder-decisions-needed.md` under OD-W2-04 and on the paid-pilot checklist (Z-97). It blocks the beta. Building it is separate work.
