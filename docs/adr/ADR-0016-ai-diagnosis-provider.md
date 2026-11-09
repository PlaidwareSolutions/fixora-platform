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
