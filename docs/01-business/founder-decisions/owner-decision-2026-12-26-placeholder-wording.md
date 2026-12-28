# Owner Decision 2026-12-26: Draft Wording Reads Like the Finished Product

| Record | |
| --- | --- |
| Date | 2026-12-26 |
| Decided by | A part-owner of Fixora |
| How reached | The part-owner looked at the web apps and told the engineering lead what to change |
| Related | OD-W2-03, OD-W2-04, OD-W2-05, OD-W2-07, OD-W6-12, OD-W9-22, FD-14; rule R-1; `scripts/release-gates/` |

## Decision

**Every sentence, question, heading and button a person sees reads like the finished product.** A text whose final wording still waits for the owner or counsel is a realistic, careful draft that ends with "(Placeholder)", small, once per card or section.

No screen says "PLACEHOLDER (not for release)", "Test version" on a page of work, a decision number, "counsel", "fixture" or "governed", with the one exception below.

## The exception: an earlier founder decision stands

**FD-13 (statement 4), founder round 16 and OD-W7-13 are unchanged.** The interim warranty and maintenance wording and the interim sign-off statement keep the label "INTERIM — pending counsel review" exactly as those decisions require it. This record does not amend them; only the founder can.

## The limits that go with it

1. **What protects people stays as strong as it was.** Draft sets keep the status `NOT_FOR_RELEASE`, every release assertion refuses them, Production refuses to start with them, and the release gate check still counts them as open gates. Only the words on the screen change.
2. **Drafts promise nothing.** No guarantee, time, price, legal right or approval that is not built or decided. Terms, the privacy notice and consents say that the final text is being prepared. Nobody is told that they agreed to final terms.
3. **Safety text says what the system really does.** A safety question may read as a real one only if the answer really has that effect. General emergency advice (leave the home, call 911 or the gas company) is allowed; no other advice is invented.
4. **Staff and manager apps.** "Test version: do not use with real data" stands once, small, on the sign-in page and under "About this app".

## Consequences (engineering reading)

- **The two safety questions are not hazard questions yet.** An answer changes nothing, alerts nobody and is not shown to the reviewer. The drafts say so. Until an answer has an effect, this blocks the beta.
- **The homeowner app and the server's diagnosis wording follow this first.** The staff, contractor and technician apps, and a repository test that holds the rule, come in requests of their own.
- **Earlier instructions that a placeholder must say "not for release" on the screen are replaced** by this record, except the label named above. The status and the refusals they described are not.
- **This approves no wording.** Counsel and the owner still supply the final texts (gates RG-11, RG-17 to RG-20, RG-23, RG-26).

## Counsel status

Still needed for every final text. This record asks counsel nothing new.
