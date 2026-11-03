# Policy-context schemas

One `<policy-name>.schema.json` per declared code policy (ADR-0010 PE-25; FIX-RISK-002 decision
D14): the closed JSON Schema subset of `domains/trust-risk/src/domain/value-objects/policy-context-schema.ts`
(identifiers, enumerations, numbers, booleans, dates, lists and nested objects of those; no free
text; no property named for personal data). The file equals the `contextSchema` literal its
definition module exports (`ARCH_POLICY_DEFINITION_SNAPSHOT`), and the Trust & Risk contract test
`policy-context-schemas.contract.test.ts` checks every file here. No policy is declared in Wave 1,
so the directory holds no schema yet.
