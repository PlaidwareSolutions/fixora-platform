# G-HO-018-1 - Phase 1 plan: the support page reads like a finished page, and says that the line is not open

**Work item:** answer 6 of the owner record of 2026-12-26 ("put any demo placeholder"; `owner-decision-2026-12-26-six-answers.md`, on branch `req/operations-incident-cases` until it merges). Not a catalog requirement. Review tier STANDARD.
**Branch:** `req/support-demo-page`, from `origin/main` at `4768fcf9f`.
**Nothing is decided here:** no hours, no channel, no supplier, no person. FD-15 and OD-W11-09 stay open.

## What exists

`/support` on `main` says "Placeholder - not for release. Support contact details are being set up." A finished-looking version exists on the paused branch `wip/2026-12-26-homeowner-placeholder`, together with the new wording of many other pages.

## Change

1. The support page of that branch, taken as it is: an example phone number from the range kept for fiction (555-01xx), an example address under `.example`, which no mail can reach, example hours, the sentence "These are examples. The support line is not open yet." with one quiet "(Placeholder)", and three links to what a person can already do without waiting. The number and the address are not links, so nobody can call or write to them by mistake.
2. The `Placeholder` component of that branch, unchanged, with its style.
3. The release gate register finds the page again. On `main` the entry RG-20 no longer matched the page, so the check reported the gate as gone while the page still had no contact. A test now proves that RG-20 is found.
4. The page writes no emergency advice (AC-04 of FIX-HO-004: the homeowner app writes none; the scan stays as it is).
5. A proposal for the AI support agent, in `docs/execution/wave-12/support-agent-proposal.md`. It is an idea and not in the catalog.

## Joining the paused branch later

The page, the component, the register line and the page's test are the same text as on that branch, so git joins them without a conflict. The scan that forbids the old marks in the whole app stays on that branch: the other pages still carry them.

## Tests

The page's own test; the register test; the wording scans of the app; the browser tests that open `/support`, with the accessibility and large-text checks.
