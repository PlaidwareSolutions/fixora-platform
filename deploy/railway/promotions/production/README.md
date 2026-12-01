# Production promotion approvals (FIX-DEP-008 D-1)

One JSON file per approved Production promotion, added by a pull request labelled `needs-owner`
that the owner merges: the merge is the approval. Name: `<UTC date>-<first 7 hex of the commit>.json`.
An approval is never edited; a new promotion is a new file. `node scripts/railway/promote.mjs check
--sha <commit>` reads it from `main` and refuses a promotion without it.

```json
{
  "environment": "production",
  "commit": "<40 hex: the commit to promote, green on main>",
  "approved_by": "owner",
  "approved_at": "YYYY-MM-DDTHH:MM:SSZ",
  "staging_smoke": "<the SUMMARY line of smoke.mjs --environment staging --sha <commit>, result=PASS>",
  "rollback_to": "<40 hex: the commit Production runs now> or null for the first release"
}
```

No personal name, no secret and no link to a private system: the repository is public. The
procedure is `deploy/railway/README.md`, "Production promotion and rollback (FIX-DEP-008)".
