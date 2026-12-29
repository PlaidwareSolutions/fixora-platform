# @fixora/platform-business-settings

Values staff change that are neither a policy, a feature flag nor process configuration (ADR-0024).
Created by **FIX-MGMT-008 Part 2**. One setting exists: `SUPPORT_CONTACT`, the phone number, email
address and hours on the support pages.

| Item         | Value                                                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/business-settings` (Repository & Workspace Specification section 2)                                                           |
| Preset       | `@fixora/tsconfig/node.json`: server-only                                                                                               |
| Store        | `platform.business_settings` (versions, append only) and `platform.business_setting_changes` (drafts and their steps), migration `0175` |
| Dependencies | `@fixora/platform-database`, `platform-audit`, `platform-errors`, `@fixora/shared-types`                                                |
| Plan         | `docs/implementation/FIX-MGMT-008-part-2-plan.md`                                                                                       |

- `createSettingCommands`: `draft`, `validate`, `approve`, `activate`, `decline`, each in the caller's
  transaction with an expected version, a reason and one audit row. A person who did not draft a
  change approves it. Going back drafts the value of the version before, and takes the same steps.
- `createSettingReads`: the staff list.
- `createSupportContactSource`: the contact for everybody, with nothing about who wrote it. One
  process asks the database at most once in 30 seconds.
- `placeholdersPermitted` is `false` in Production: a value marked as a placeholder is then neither
  approved, activated nor shown.

What belongs elsewhere: a rule about price, safety or permission is a policy
(`@fixora/platform-policy`); a choice between two versions of the code is a flag
(`@fixora/platform-feature-flags`); an address of a service or a secret is environment configuration
(`@fixora/platform-config`). A second setting needs its check in `src/settings.ts`, its rule in the
database and its place in the contract, reviewed as one change.
