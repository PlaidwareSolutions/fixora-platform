# Z-131: reading one's own consents, whatever role one has

**Row:** Z-131 of `docs/execution/wave-11/paid-pilot-readiness-checklist.md`. **Review tier: HIGH** (consent, authorization).
**Branch:** `req/Z-131-own-consent-read`, from `main` at `06491c17a`.
**Decided 2027-01-01** under the part-owner's standing instruction of 2026-12-31: the recommended option was taken, here and for D-4.

## 1. Before this change

| On one's own account | Needs the homeowner role | Suspended account | Closed account |
| --- | --- | --- | --- |
| Give a consent | yes | no | no |
| Read the state, the history, the voice-input consent | yes | no | no |
| Withdraw, any type | no (FIX-ID-010) | yes | no |

Every registration gives the homeowner role, and staff can take it away. Somebody without it could withdraw a consent but could not see whether there was one. The technician app needs the read to show "Turn it off" correctly (FIX-TECH-024 D-14, D-15).

## 2. Decisions

| # | Decision | Not taken |
| --- | --- | --- |
| D-1 | The one exception in the authorizer that lets `consent.withdraw` through without a role also lets `consent.read` through: for a registered person, on no resource or on their own id. ADR-0012, amendment of 2027-01-01 | Linking the key to more roles: a person with no role at all would still be refused, and every later role would need the link |
| D-2 | All three reads, since they share the key and the question: `/me/consents`, `/me/consents/history`, `/me/voice-input-consent`. Each takes the person from the sign-in, never from the request | A new route for voice input only |
| D-3 | Giving a consent keeps needing the role. `/me/permissions` lists what roles give, so it does not change | |
| D-4 | A suspended account keeps withdrawing without reading. ADR-0012 R18 names its exceptions one by one, and this row adds none | Marking `consent.read` as a recovery key |
| D-5 | No new field, event, audit row, migration, wording or retention value. Reading wrote no audit row before and writes none now | |

## 3. The microphone

A person without the role can now read that voice input is offered and not agreed to. That alone brings no microphone: the technician app also asks for the offer of dictation, which needs `dictation.create`, and that key stays with the homeowner role.

## 4. Proof

- `authorizer.integration.test.ts`: own id and no id allowed; another person's id, an id nobody has, any other resource, an organization and an unregistered person refused; suspended and closed refused.
- `voice-input-consent.integration.test.ts`, over HTTP: somebody who was only ever a technician, and somebody who was only ever staff, read and withdraw and cannot give; their first answer equals, word for word, that of a homeowner who never agreed.
- The same file: a request that names another person changes nothing in the answer, whether that person has a consent or does not exist.
