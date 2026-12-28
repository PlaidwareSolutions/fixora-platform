# An organization invitation is for one person

**Register:** `docs/05-platform/security-threat-model.md`, TM-A-37. **Review tier:** HIGH (authorization, personal data). Recommended option taken under the part-owner's standing instruction (2026-12-28), except the use of the sign-in address, which waits for the owner (section 4).

**Not merged before:** the owner accepts the ADR-0014 addition of 2026-12-28, and the live check of section 3 passed.

## 1. The rule

`InviteToOrganization` names the email address the invited person signs in with. `AcceptOrganizationInvitation` works only for a person whose verified sign-in address, as the identity provider reports it for that request, is that address. The server decides it, in the transaction that locks the invitation. Single use, the recent sign-in for an administrator and the lifetime of 7 days (OD-W3-08) stay as they are.

| ID | Decision | Rejected |
| --- | --- | --- |
| CI-1 | Stored: an HMAC-SHA-256 of the address under the secret of the link. The secret is stored nowhere, so the stored value gives the address to nobody | The address itself: personal data to keep, protect and erase. A plain hash: an address can be guessed from it |
| CI-2 | The letters A to Z compare without their case; nothing else is changed | Exact spelling: a person typed the address. Folding every letter: two different addresses could become one |
| CI-3 | Anybody else gets the one refusal of an unusable link (`IDENTITY_INVITATION_NOT_VALID`), after the same reads. Nothing is written, and the invited person can still accept | A message of its own: it would say that the link is good and for somebody else |
| CI-4 | The check comes before "you already belong to this company" | After it: the answer would tell a member something about a link that is not theirs |
| CI-5 | An invitation made before migration `0166` (a provisional number) is for nobody and is not accepted. It ends by its own expiry. The company's page and the Operations page say that a new invitation is needed | Accepting it on the old terms until it expires |
| CI-6 | `invited_email` is optional in the contract and refused by the server when it is missing (`IDENTITY_REQUEST_INVALID`) | Required in the contract: a breaking change under the contract rules |
| CI-7 | The address is in no log, event, audit row, error or stored answer. It is left out of the stored fingerprint of the request (`privateBodyFields`) and of the hash in the staff script's record, because both could be guessed from. A repeated key with another address therefore answers the first invitation | Keeping it in the fingerprint |

## 2. What people see

- **Company:** the form asks for the technician's address, says that only that person can use the link, and repeats the address beside the link.
- **Operations:** the same for the company's administrator. No list of open invitations exists, so nobody can be shown which older ones are open; both pages say it in words.
- **The person who opens the link:** the technician app's text for a link that cannot be used stays true. A follow-up may add "sign in with the address the company used"; the technician app is not touched here, because other work on it is waiting.

## 3. The live check, on Staging, with a synthetic test account

The provider's public documentation (read 2026-12-28) describes the entries of `user.emails` with `email_id`, `email` (text) and `verified` (true or false). It names no mark for a primary address and says nothing about upper and lower case. The adapter was built and tested against a fake. Before this merges, look at one real answer of `sessions.authenticate` and record, without the address:

1. Is the address in `user.emails[].email`, as text?
2. Is `verified` a boolean `true` for the address the code was sent to?
3. Is there any mark of a primary address? The adapter uses none.
4. Sign in with an upper-case letter in the address: which spelling comes back? CI-2 covers both.
5. Does the same person ever have two verified entries, for example after a change of address? Then no address is named, and that person cannot accept.

If any answer differs, the adapter names no address and every acceptance is refused: it fails closed. Then the adapter is changed first.

## 4. ADR

ADR-0014, amendment of 2026-11-27, proposes that the sign-in facts carry `verifiedEmail`. Its status is with the owner. The addition of 2026-12-28 is **Proposed**: the same address also decides who may accept an invitation. This branch contains the adapter half of both.

## 5. Order of release

Migration, then API, then the two web apps. Between the API and the apps, an old page cannot create an invitation (it sends no address) and says that the request was not accepted. No page can create one that nobody can use.

## 6. Tests

- Customer & Identity, real PostgreSQL: the invited person accepts in another spelling; anybody else, and a person without a named address, gets the answer of a used link and nothing is written; an invitation without the value is refused; the value is fixed; no address in any row, event or log line.
- API: the same over HTTP, the stored fingerprint, a refusal without the address.
- Provider adapter: one, none and several verified entries, and entries of another shape.
- Browser suites: the forms, and the onboarding journeys with an address for each person.

## 7. Limits

- A person who signs in with an address that differs from the one the company typed needs a new invitation.
- Whoever controls the invited mailbox can accept, as with every sign-in.
