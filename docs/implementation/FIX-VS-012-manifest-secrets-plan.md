# Plan: secrets in the Railway manifests, by name

**Requirement:** follow-up to the review of FIX-VS-012 Part 2b; it completes no requirement. **Tier:** HIGH (operating model section 13: a deployment control). An independent reviewer reads it before it merges.
**Basis:** FIX-HO-001 D-8 (the owner seals a secret on Railway; a manifest holds its name only). No new decision.

## Goal

The manifest check holds that rule for every secret the programs declare, by the name of the key. It asks the code which keys are secrets, so a new one is covered without another list to keep.

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| S-1 | Which keys | Every key that a configuration section marks as a secret, read from the sections the check already reads | A list written by hand in the rules |
| S-2 | Where | Every service and all three environments. A staff web server has no section of its own, so it is held to the same list | The API and the workers only |
| S-3 | Exception | The database and Redis addresses, which are fixed Railway references and have their own rule | None |
| S-4 | What it says | The service and the key's name, never the value (`RAILWAY_VARIABLE_SECRET`) | Repeating the value |

**Also in this change:** a test asked for by the review of FIX-PROD-005 Part 3. A copy that was already cleaned goes to the back of the clean-up queue when it is looked at again, so a full round reaches every copy. The program does this already; only the test is new. One outdated sentence about Part 3 is taken out of that plan.

**Not in this change:** the manifests' values, any sealed variable, anything on Railway or Staging, any program's behaviour.

## Tests

- Each declared secret is tried on each service that reads it, in each environment, and is refused.
- The names found in the code are compared with a pinned list, so a change of either is seen.
- The committed manifests pass unchanged.
- The clean-up round, on a real database.
- Each rule broken by hand: the rule removed, the list cut short, the queue step removed. Each made a test fail.

**Rollback:** revert. Nothing deployed changes.
