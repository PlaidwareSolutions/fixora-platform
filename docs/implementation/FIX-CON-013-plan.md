# FIX-CON-013 plan: the company starts and follows its own payment setup

Requirement: `docs/requirements/wave-6/FIX-CON-013.md`. Decision: `docs/01-business/founder-decisions/owner-decision-2026-12-24-payee-signup-minimum-price-job-results.md`, statement 1 (OD-W6-21 option B). Test money only. Tier HIGH. Every choice below is the recommended option taken under the part-owner's standing instruction, not a separate answer.

## Part 1: the status only

- **D-1, a read of its own.** `GetOwnPayeeSetup`, `GET /api/v1/contractors/{contractorId}/payment-setup`. The staff read (`GetPayeeSetup`) refuses members of the company and says more than a company should read.
- **D-2, who.** `contractor.payout-report.read`: for the company in the path, held by its administrator only. No migration.
- **D-3, states.**

| State | When |
| --- | --- |
| `NOT_AVAILABLE` | No account, and none can be made in this environment |
| `NOT_STARTED` | No account and no request for one |
| `BEING_PREPARED` | A request without its final answer, a person at Fixora settles something about the account, or the account's payouts are not held for release by a person (Fixora's own setting). The company is not told which, and can do nothing, except send an open request again that nobody has to settle first (`next_step` is then `START`) |
| `DETAILS_NEEDED` | The account exists, and the provider's newest answer is that details are missing or the account is restricted, or there is no answer yet |
| `READY` | The provider's newest answer is that the account is active |

- **D-4, the provider's answer.** The newest stored one, however old, with its time (`provider_answered_at`). With an account and no stored answer the state is `DETAILS_NEEDED` with no time, and the page says that nothing was heard yet. The page view asks the provider nothing. What a hold or a payout needs (an answer of the last 15 minutes) is unchanged and is not decided from this read.
- **D-5, never in the answer.** The account, an address, a staff member, an item, a reason, or whether the provider restricted the account. A restricted account reads `DETAILS_NEEDED`, because the company finds out at the provider what is missing.
- **D-6, the page.** A card at the top of `/payouts`. Part 1 has no button: until Part 2 the card says that Fixora sends the address. Its words are drafts, marked "(Placeholder)".

## Part 2: start and new address

- **D-7, two commands.** `StartOwnPayeeSetup` (`POST .../payment-setup`) and `RenewOwnPayeeSetupAddress` (`POST .../payment-setup/address`). They share the recorded request, the company lock and the account of the staff commands, so a company has one account whoever asks first. Empty body; no idempotency record, because that record would keep the address.
- **D-8, who.** A permission of its own, `payee.onboard-own` (one identity migration), held by the company's administrator only, with a sign-in of the last 15 minutes. It is checked at every request: from the next request on, a removed administrator gets no new address, and a new one goes on with the same account. Accepted for test money.
- **D-9, `next_step`.** The status read also answers what the administrator can do now: `START`, `ADDRESS` or nothing. A request that the provider did not take can be repeated by the company; one that a person has to settle cannot. The server decides it, and each command checks everything again.
- **D-10, what the company is told.** An open item about the account and a setting of the account both read `COMMERCE_PAYEE_SETUP_BEING_PREPARED`. The staff routes keep their own codes.
- **D-11, where setup is withheld.** The company's request is refused before anything is recorded or sent. The staff commands are unchanged.
- **D-12, the page.** One button, one request per press, never repeated by itself. The window moves to the address at once; only `https` is accepted, and the address is not shown, kept or reported. After any other end the page says what came of it and reads the state again.
- **D-12a, an account whose setup is withheld here (2026-12-31).** The server answers `DETAILS_NEEDED` and offers no step. The page then says that payment setup is not open just now, and no longer sends the company to a page it cannot open. Draft words, as all of them.
- **D-13, the way back.** The provider sends the person to `/payouts?setup=back` or `/payouts?setup=expired`. Neither proves anything: the page shows the last stored answer. These addresses belong to `payeeOnboarding`; no environment value changes here.

## Part 3: a notice to every administrator

Taken for test money under the part-owner's standing instruction; D-14 to D-17 stay open for the owner before live keys (G-CON-013-2). Steps a to c are the server side; step d is the list in the Contractor app (D-23 to D-25).

- **D-14, when.** At every request for the setup or for a new address, staff included, and when staff confirm which account is the company's or ask for it again. That is each place where a person is recorded as one who never releases the company's payouts (`recordSetupPerson`), so no way is forgotten. It is announced before the provider answers: somebody asked, also when no address came.
- **D-15, not switchable, by its type.** FIX-ENG-002 and FIX-ENG-003 ask for the person's preference before every notice, and no notice is essential while OD-W7-12 is open. This one type is an exception, named once in `delivery-rules.ts`: no choice made means "off", so the warning would otherwise reach almost nobody. A staff suppression, a refused consent and a closed or suspended account still stop it. Every other type needs the preference. The owner decides with OD-W7-12 whether it stays.
- **D-16, in the app only.** No email and no text message.
- **D-17, the words.** A template that staff write and activate, key `PAYEE_SETUP_REQUESTED`, in-app. No text is in the code, and without a template no notice is made. Draft: "Somebody asked to start or continue the payment setup of your company. If you did not expect this, contact Fixora. (Placeholder)". That does not quite fit the case in which staff confirmed an account: nobody asked then. The draft for the owner covers both: "Somebody asked about, or worked on, the payment setup of your company. If you did not expect this, contact Fixora. (Placeholder)".
- **D-18, the event.** `PAYEE_SETUP_REQUESTED` version 1 (Commerce): the company and the instant, in the transaction of the request. As every event it names the acting account by id; nothing else about a person.
- **D-19, who gets it.** Engagement asks Customer & Identity `ListOrganizationAdministrators` when it writes the notice: the active administrators of that very company at that moment, the one who asked included. One notice for each person and event, also when the event comes again. An administrator removed after the notice was written and before it was sent still gets it. That is accepted: it names nobody and holds nothing but the company's id.
- **D-20, the right to read it.** No new right and no migration. Every account gets the homeowner role when it is made, and that role carries the two notice rights. They answer a person their own notices only. A link of those rights to `contractor_admin` would do nothing, because notice rights count only on a role for the whole platform, and widening that check is not part of this work.
- **D-21, an administrator who lost that role, or no administrator at all.** Recorded for the named engineer among the Engagement records (`docs/runbooks/account-erasure.md`), with the number of people and never who. No staff screen shows these records (G-CON-013-4).
- **D-22, the Homeowner app.** An administrator can open it with the same account. It shows the plain text, without a link, and counts it as unread like any other notice. Leaving it out would need a filter in the server's list and count, and would hide the warning.
- **D-23, the list in the Contractor app (step d).** `/notifications`, with a menu entry that carries the server's unread number; on a phone the closed menu button carries it too. It is read on every page, on return to the tab or the network and after a notice was marked as read. At the same moments the page reads its list again, so the two fit; the old list stays until the answer is there. While older notices are open the list is left alone, and the page says that there may be newer ones. After one was marked the list is read again too; with older ones open the page says so only when the number shows that one arrived. That unread ones are older is said only while the list is known to fit the number. A failed read shows no number. The page has the newest notices, older ones on request, "Mark as read" for each unread one, and "Check for new ones". A notice of this company and of the type `PAYEE_SETUP_REQUESTED` leads to `/payouts`, with a second link to `/support`. A subject and a body are shown as text only. No change to the API.
- **D-24, a technician of the company.** No menu entry, no number, and the usual refusal at the address; nothing is asked of the server. The server writes them no notice of the company (D-19), and what they get as a homeowner is not this app's. An administrator who is a technician too is an administrator here.
- **D-25, the administrator's notices from elsewhere.** The server answers and counts all notices of the account together. The list shows them all, so the number in the menu always fits it. One that is not about this company (their own home, another company) is plain text, says so, and has no link. Leaving them out would need a filter in the server's list and count, or a number that the page cannot explain. To be decided again if the notice templates ever get variables: today a text is the same for everybody and names no person, address or time. An administrator of two companies sees no page of this app at all, this one included, because the app cannot switch between companies (FIX-CON-001 D-2). They get the notice, and find it only in the Homeowner app.

**Release order: the new `fixora-worker` before the new `fixora-api`**, and the worker is not rolled back below it while that API runs. An older worker refuses the event and no notice is made; how to repair it is in `docs/runbooks/staff-script.md`.

## The acceptance boxes on 2026-12-31

Short names: **own** `payee-own-setup.integration.test.ts`, **status** `payee-onboarding.integration.test.ts` (section "for the company itself"), both in `domains/commerce/src/application/commands/`; **matrix** `commerce-matrix.integration.test.ts` and **notices** `payee-setup-notices.integration.test.ts` in `apps/api/src/`; **real** `con-013-payment-setup.spec.ts` (browser, Fixora's real server, scripted provider) and **mocked** `con-013-payment-setup-states.spec.ts` in `tests/e2e/src/specs/`.

| Box | State | What proves it |
| --- | --- | --- |
| 1. How far, the time of the answer, never an account number | Met | **status**: every state, the newest answer and its time, and the closed list of fields. **real**: not started, details needed, being prepared, finished with the time, and the account is not in the page |
| 2. Start and new address with a recent sign-in; the provider's page; address not stored, logged or audited | Met | **real**: a sign-in of 16 minutes ago makes nothing, a new one leads to the address the provider gave. **notices**: the server refuses the old sign-in on both routes, and neither address is in an event, an audit record, a notice, the log of the API or the log of the worker. **own**: in no table and no kept provider answer. **mocked**: not in the browser's storage. The provider's page is a stand-in here; the real one is box 7 |
| 3. Never a second account | Met | **own**: a second start, two administrators and a double press at once, the company and staff at once (both orders), a call that was not taken, a lost answer |
| 4. Refused: technician, another company's administrator, homeowner, staff | Met | **matrix**: each on the read and on both commands. **real**: the same four on the three routes |
| 5. Withheld or an open item: said, and no button | Met | **own** and **status**: refused before anything is written or sent; no step is offered, with and without an account. **real**: the open item. **mocked**: the withheld setup, without an account and with one. The company reads of an open item only that Fixora is working on its setup (D-5) |
| 6. Browser specs, mocked and unmocked | Met | **mocked** (each answer is checked against the contract) and **real**. A withheld setup is a fact of the whole environment, so the browser shows it only mocked |
| 7. One company finishes the setup in test mode on Staging | **Open** | Needs the account settings (P2-O4), the Staging row of `PAYMENT_ENVIRONMENTS` and the provider switched on |

## Open before live keys

- **G-CON-013-1.** Sign-in strength for a company's own payment setup; to be decided before live keys.
- **G-CON-013-2.** The notice of Part 3: when it is made, that it cannot be switched off (OD-W7-12), that it stays in the app, and its words (both drafts are in D-17).
- **G-CON-013-3.** Limits for the company's own payment setup. They must cover its notices too: today every request makes one for each administrator, however many come in a row. A repeat must not simply be dropped, because the one that matters could be among them; for example one notice can stand for several requests and say so.
- **G-CON-013-4.** A staff screen for notices that could not be made, so that a person hears of a company nobody could be told about.
- **Known limits of the hint "There may be newer notifications"** (step d; rare, and "Check for new ones" shows everything): when the answer to "Mark as read" was lost and the button is pressed again, the hint can be missing or appear without a newer notice; when a mark is refused while a notice arrives and older ones are open, it is missing.
- **An administrator of two companies** cannot read these notices in the Contractor app, or start a setup there (D-25; FIX-CON-001 D-2). A way to choose the company is needed first.
- The wording.
