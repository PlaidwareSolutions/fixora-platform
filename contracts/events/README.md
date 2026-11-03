# contracts/events

The machine-readable canonical event contracts (FIX-EVT-001). Validated by
`@fixora/platform-events`: `pnpm events:validate` from the root, and the contract suite under
`pnpm test:contract` and `pnpm test`, so the CI gate refuses a pull request that breaks them.

| File                                | Role                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `registry.json`                     | Every catalogued event identity (constant, type, owner, version, classification) with a `status`: `pending` until its owning domain registers a contract, `registered` once `payload_schema` and `examples` exist. Mirrors `docs/05-platform/canonical-event-registry.yaml`; `scripts/event-registry-mirror.test.mjs` fails on any drift |
| `registry.schema.json`              | The shape of `registry.json`                                                                                                                                                                                                                                                                                                             |
| `envelope.v1.schema.json`           | The canonical envelope, version 1: fourteen required fields, nothing else (Catalog section 3; Day-4 section 13.1 for the flat `actor_type` and `actor_id`)                                                                                                                                                                               |
| `<owner>/<fact>.v<n>.schema.json`   | A registered event's payload schema (JSON Schema 2020-12, strict: no unknown keywords, formats limited to `uuid` and `date-time`)                                                                                                                                                                                                        |
| `<owner>/<fact>.v<n>.examples.json` | At least one complete envelope that validates against the envelope schema, the registry and the payload schema; the contract suite re-validates every example                                                                                                                                                                            |

## Rules

- **Naming.** `event_type` is `fixora.<owner with - as _>.<constant in lower case>`; the loader
  refuses anything else (`EVT_REGISTRY_NAMING`). Nothing is renamed automatically.
- **One version, one schema.** A breaking change is a new `version` entry with its own schema and
  examples; an old version is never repurposed (Catalog section 5). The loader and validator already
  support several versions of one type; the first second-version entry also needs a matching entry
  in `docs/05-platform/canonical-event-registry.yaml` and a change to `scripts/validate-workspace.mjs`,
  which today keys the catalog by constant alone, in the requirement that first needs it.
- **The actor is an ADR-0012 actor.** `actor_type` is `user`, `system` or `anonymous`, never a
  role name (envelope schema). `actor_id` must fit it, which the validator checks against the
  system-actor registry `contracts/schemas/system-actors.json` (`EVENT_ACTOR_INVALID`): `user` is
  the internal User id and never a registry id, `system` a registered entry other than `anonymous`,
  `anonymous` the registry's single `anonymous` entry. An operations agent acting on a homeowner's
  case is `user` with the agent's own id (FIX-ID-001).
- **Metadata agrees with the registry.** `metadata.producer` is the owner; `metadata.schema` is
  `<event_type>.v<event_version>`. The validator checks both.
- **Payloads are facts, not rows.** Identifiers and business facts only: no secrets, documents,
  media or aggregate dumps (Catalog section 10). Examples use conspicuous fixture identifiers.
- **Fail closed.** A tree with any finding does not load; a candidate event with any issue is not
  an event. Findings and issues carry codes and JSON pointers, never values.

## Registering an event

1. Add `<owner>/<fact>.v1.schema.json` and `<owner>/<fact>.v1.examples.json` under the owning
   domain's directory.
2. Change the entry in `registry.json` to `"status": "registered"` with the two paths.
3. Add the payload type to `@fixora/event-types`.
4. Run `pnpm events:validate` and `pnpm test:contract`.

The first registered event is `fixora.customer_identity.consent_granted` v1 (decision D6). FIX-RISK-004
registered `fixora.trust_risk.policy_version_activated` and `fixora.trust_risk.policy_version_retired`
v1, with their payload types in the owning domain's `src/contracts/events.ts` (the requirement's
step 3), not in `@fixora/event-types`. The `pii_classification` and `retention_class` fields of
Catalog section 24 belong to FIX-HOME-004 and are not yet recorded per event.
