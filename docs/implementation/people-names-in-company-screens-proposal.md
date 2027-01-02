# Proposal: a name for each person in the company screens

**Status:** PROPOSAL, waiting for the owner. Nothing here is built or decided. **Review tier if built:** HIGH (personal data).

## In plain words

In the contractor app a company sees each of its people as a short code, for example "Technician 4f2a91c0", because the server gives no names (FIX-CON-003 "Names", FIX-CON-011 G-2). A person has one code under Technicians and another one under Team and roles. With more than two people nobody can tell who is who.

**Proposed:** the company's administrator may type one short label for each person, such as "Sam, day team". Only the administrators of that company see it. It is the company's own note. It is not a checked name, and homeowners never see it.

## What the owner decides

| # | Question | Recommended |
| --- | --- | --- |
| Q-1 | May an administrator write a label for the people of their company? | Yes, optional, one per person |
| Q-2 | Who sees it? | The administrators of that company. The person it is about can ask for it (export). Not other technicians, homeowners or other companies |
| Q-3 | May Fixora staff see it? | No, not in this step |
| Q-4 | Does counsel need to look at it first? | Yes: it is personal data that a company writes about a worker, and the privacy notice has to name it |

## Data

- One column, `member_label`, on `identity.organization_memberships` (Customer & Identity owns data about people). Text, 1 to 40 characters after trimming, one line, or empty. Classified CONFIDENTIAL, personal data.
- One place only. Supply stores no copy. The technician reads get it through the API: the technician's user id is known to the server and finds the membership of the same company.
- A technician who was invited and has not joined has no membership, so the screen keeps the short code until they join.
- The form says: "Only administrators of your company see this. Do not write anything private." The final words are the owner's.

## Who may do what

| Action | Permission |
| --- | --- |
| Read the label | the member list and technician reads, for an administrator of that company; left out of the answer for everybody else |
| Write or clear it | a new permission of the company's administrator role, checked by the server, with the version of the membership so that two administrators do not overwrite each other |

A company that is not the person's gets the same refusal as today; it cannot learn that a label exists.

## Where it never goes

Logs, traces, events, analytics, error reports, notifications, addresses of pages, and anything a homeowner sees. The audit record says that the label was changed and by whom, not what it says.

## Removal, export and erasure

- **The person leaves the company:** the label is cleared in the same transaction that ends the membership.
- **Export:** a person's data export includes the label that each company wrote about them, with the company it belongs to.
- **Erasure:** `EraseUserPersonalData` clears any label left on the person's memberships.
- **Backups:** the existing retention rules apply; nothing new.

## Steps if it is approved

1. Migration, the command `SetOrganizationMemberLabel`, the permission, the removal and erasure changes, and the export part.
2. The contract: `label` (null when there is none) on the member and technician reads, one route to set it.
3. The contractor app: the label with the short code beside it on Technicians and Team and roles, one small form on the person's page.

## Tests

- An administrator sets, changes and clears a label; a second administrator with an older version is refused.
- A technician of the company, another company's administrator, a homeowner and a signed-out caller neither read nor write it.
- Too long, more than one line and control characters are refused.
- Markup in a label is shown as text.
- After removal, and after erasure, the column is empty; the export holds the label before that.
- No event, log line, audit row or analytics event contains the text (scan with a marked value).
- The screens at 390 px with the longest label, and with none.

## Not proposed

Real names, photos or contact details; a name shown to homeowners; staff access. The smaller step without personal data, one same code for a person in both lists, needs the technician id on the member read and could be done on its own.
