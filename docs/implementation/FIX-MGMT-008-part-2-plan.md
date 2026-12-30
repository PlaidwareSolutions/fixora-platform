# FIX-MGMT-008 - Plan, Part 2: the support contact

**Requirement:** `docs/requirements/wave-9/FIX-MGMT-008.md`. **Review tier:** HIGH. **Part 2 of 2:** general business configuration (G-MGMT-008-1), for one setting. Part 1 is the demo price list (`docs/implementation/FIX-MGMT-008-plan.md`). No real contact is approved.

## In plain words

Staff set the phone number, email address and hours that customers and companies see on the support pages. **Example:** (512) 555-0142 (Placeholder). One person enters it, a second person approves it, and then it appears on both support pages without a release. Before this, both pages could only say that the support line is not open.

## Decisions (recommended option taken under the part-owner's standing instruction)

| # | Decision | Why |
| --- | --- | --- |
| E-1 | A small store for settings the code declares; one exists, `SUPPORT_CONTACT` (ADR-0024, option C of OD-W9-19) | It is the smallest real value that is neither a policy, a flag nor process configuration |
| E-2 | Draft, validation, approval by a second person, activation, or declined. Going back is a new version through the same steps | The objective of the requirement; the same shape as policies and flags |
| E-3 | A contact marked as a placeholder must use a 555-01xx number and a reserved example domain, and such a contact must be marked. A contact that is not marked may not say "placeholder" in its hours | Nobody can ring or write to an example |
| E-4 | Production neither approves, activates nor shows a placeholder | The real contact is open (FD-15, OD-W11-09) |
| E-5 | `/manage/config` can enter examples only | No owner approved a real contact. The server accepts an unmarked one, so the page is what changes when there is one (G-MGMT-008-3). Where examples are not accepted, the page offers nothing to set |
| E-6 | Three permissions, `platform_admin` only (ADR-0012, note of 2026-12-29). Approval and activation need a recent sign-in | As for policy versions |
| E-7 | The public read keeps its answer for 30 seconds in each process; HTTP stays `no-store` | A changed contact is seen soon, and many readers cost one database read. The rate limit is the edge class of the other public reads, whose numbers are open (OD-SEC-002-01) |
| E-8 | The support pages show an example as plain text; phone and email are links only when the contact is no example, built from a value the page checks again | A tap on an example would ring nobody |
| E-9 | No contact in use: "The support line is not open yet." A failed read: "We could not get our contact details just now", with "Try again" | "Not open" would be untrue when only the read failed. A contact in use that the rules no longer accept (stored by a release with a looser rule: the database repeats every rule but the one about the word "placeholder" in the hours) is a failed read as well: the public read answers an error, never "no contact". `/manage/config` still shows it as it is stored, and the error ends when another contact is put in use. In Production that can only be a real earlier contact, because the page enters examples only |
| E-10 | The rest of each support page does not wait for the read | The page is useful without a contact |

## Demo values, to copy

On `/manage/config`, staff login A enters these and presses "Make ready for approval". Staff login B presses "Approve this contact", then "Start using this contact".

| Field | Value |
| --- | --- |
| Phone number | `(512) 555-0142` |
| Email address | `support@fixora.example` |
| Hours | `Monday to Friday, 8 am to 6 pm Central` |
| Why? | `Demo contact` |

## Proof

| Box | Test |
| --- | --- |
| 9 | `apps/management/e2e/specs/config.spec.ts` |
| 10, 12 | `platform/business-settings/src/store.integration.test.ts`, `apps/api/src/business-settings.integration.test.ts`, `config.spec.ts` |
| 11 | `platform/business-settings/src/support-contact.test.ts`, `store.integration.test.ts`, `business-settings.integration.test.ts`, `apps/management/src/lib/config/contact.test.ts` |
| 13 | `store.integration.test.ts`, `business-settings.integration.test.ts`, `config.spec.ts`, `apps/management/src/lib/config/refusals.test.ts` |
| 14, 15 | `store.integration.test.ts`, `business-settings.integration.test.ts` |
| 16 | `tests/e2e/src/specs/mgmt-008-support-contact.spec.ts`; `src/lib/support-contact.test.ts` and `src/components/support-contact.test.tsx` in both apps |

**Each key rule was broken by hand once, and a named test failed:**

| Rule taken out | Test that failed |
| --- | --- |
| A second person approves (command; the database rule has its own assertion there) | `store.integration.test.ts`: the author cannot approve their own change |
| Production refuses a placeholder at approval and activation | the same file: Production approves and activates no placeholder |
| Production does not show a placeholder | the same test |
| The expected version of a step, and of a draft | the same file: a stale version, a skipped step, a second open change |
| The audit row of a step | the same file: two people take a contact from draft to use |
| The email form | `support-contact.test.ts` |
| Nothing about the approver in the public read | `business-settings.integration.test.ts`: two people take a contact from draft to the public read |
| A contact in use that the rules no longer accept is an error, not "no contact" | `business-settings.integration.test.ts`: a contact in use that the rules no longer accept is an error; `store.integration.test.ts` has the same for the read alone |
| The hours of an unmarked contact may not say "placeholder" | `business-settings.integration.test.ts`: the hours of a contact that is not marked as an example may not call it one |
| No empty group of changes or of steps on `/manage/config` | `config.spec.ts`: where examples are not accepted no contact is offered; who may write but not decide sees no empty group of steps |
| A link only from a checked value, and none for an example | `src/lib/support-contact.test.ts` in both apps |

The browser check at phone width found one fault, now fixed: the two links were 22 px high, and are 44 px.

## Release and going back

1. The migrations, then the API and the worker. Then Management, the homeowner app and the contractor app. An app released before the API shows "We could not get our contact details just now".
2. The two migrations only add. An earlier release does not read the new tables, so going back is a release of the earlier version; the tables stay.
3. The migration numbers (0177 and 0178) are provisional: other open pull requests may take them first. Whoever merges second takes the next free numbers.

## Not delivered

Any real contact (FD-15, OD-W11-09). A second setting. A contact for each market. A way back to "no contact" after one was activated. Moving environment settings into the store. A sign for staff that a stored contact is no longer valid: `/manage/config` shows it as the one in use, while the support pages say that they could not get the contact details. A Staging run.
