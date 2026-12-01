# ADR-0016: The AI diagnosis provider is Anthropic (claude-sonnet-5-5)

**Status:** Accepted (the founder merged #287 personally, 2026-11-09)
**Date:** 2026-11-09
**Deciders:** Founder (vendor choice, round 10 addendum); engineering recorded the evidence and made no recommendation

## Context

Diagnosis & AI needs a real multimodal provider for the homeowner's case media (OD-W2-01). The founder adopted the criteria and the one-provider shape (option A) on 2026-11-05: a contract meeting FD-14 statement 7 in writing (at most 30 days' safety retention, never training), US processing, a data-processing agreement, a documented deletion route, a modellable price. Round 9 set the bake-off design: six entrants, two judged on paper (Azure OpenAI, Bedrock — enterprise contracting over the same models as two live entrants), objective scoring on eight synthetic cases, raw answers published, and **no ranking by the engineering assistant, which is an Anthropic model — the conflict is disclosed here and was disclosed at decision time.**

## Decision

The pilot's AI diagnosis provider is **Anthropic**, model **`claude-sonnet-5-5`**, chosen by the founder on 2026-11-09 from the live results: all four live entrants passed every objective criterion; the table's separators were median latency (Anthropic 5.3 s; the four ranged 3.5–26.3 s) and trial cost (Anthropic $0.0873 of a ~$0.27 total). Results and raw answers: `scripts/ai-bakeoff/results/run-2026-11-09/`.

## Consequences

- The provider sits behind the existing adapter (Constitution section 11 rule 6); replacing it is an adapter configuration, not an architecture change. FIX-DIAG-007 part 2 wires the real adapter; FIX-VS-002's real-provider half follows.
- The production API key is the founder's, sealed on the deployables that call the provider — never in code, never the bake-off key.
- **Signed vendor terms meeting FD-14 statement 7 remain the beta entry gate (OD-W2-09).** Until they are signed, only non-customer test media may reach the provider.
- The $50 monthly AI ceiling (OD-W2-12) stands, monitored on the progress report.
- The FD-14 consequences table's "Media sent to AI vendors" row now names Anthropic.
- If the terms cannot be agreed, the recorded runner-up facts (the committed results) support a fresh founder choice without a rerun.

## Dated note 2026-12-01 (PROPOSED by FIX-DIAG-011; awaiting the founder; the code already implements it)

FIX-DIAG-011 (`docs/implementation/FIX-DIAG-011-plan.md` D-16) moves the authority over which model, prompt and rule **versions** the analysis runs as from the version ids sealed on the AI worker's environment at activation to the audited AI rollout record of Diagnosis & AI (founder round 27, OD-W9-17). This note records what that changes and what it does not:

- **Unchanged.** The provider and the model this record names. A provider change is not a rollout: the record refuses a model version of another provider than the active set's, and the adapter refuses to send under a rollout naming another provider or model than it runs. Changing either stays a founder decision with a new ADR and a reviewed change of the adapter. The production API key stays the founder's, sealed; `DIAGNOSIS_AI_PROVIDER=none` stays the switch-off; signed terms (OD-W2-09) stay the beta gate.
- **Changed.** The version ids are no longer read from the worker's environment at start-up (the controlled run of FIX-VS-002 still names its own). The worker reads the active rollout before each call and sends nothing without one.
- **Owner approval.** OD-W9-17 needs the owner's recorded approval of every model version switch; no mechanism records it, so the record refuses every switch, including the first rollout of an environment (OD-DIAG-011-01). Until the founder decides how that approval is recorded, no rollout can be activated and the real provider sends nothing.

**The pull request that adds this note already implements the move** (D-17): once it merges, the deployed worker no longer reads the version ids from its environment and runs only as the active rollout, failing closed (it sends nothing, and a person reviews the case) until a rollout is active. That pull request is therefore for the owner to merge. **Rejecting this note means reverting D-17** (the worker's rollout read, `apps/ai-worker/src/analysis/real-provider/rollout.ts` and its composition, and the version-id variables restored as start-up requirements); the record and its commands can stay, unused by the worker. The founder accepts this note, asks for an ADR of its own (the code stays as it is meanwhile, failing closed), or rejects it (D-17 reverted).
