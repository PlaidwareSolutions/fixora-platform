# FIXORA

# Requirement Proposal: an AI Support Agent for Homeowners

**Status: a proposal. Not approved, not in the catalog, and nothing is built.** A part-owner is thinking about an AI agent that answers customers first (answer 6 of the owner record of 2026-12-26, `owner-decision-2026-12-26-six-answers.md`, on its way to `main` in pull request #966). That record says itself that this is an idea, not a decision. This document lists what would have to be true and decided before the idea becomes a requirement.

**Related:** FD-15 and OD-W11-09 (support hours and who answers); RG-20 (the support page has no contact); ADR-0016 (the AI provider); FD-14 (personal data); Architecture Constitution sections 8 and 11 (AI rules).

**Founder direction 2026-12-28** (`docs/01-business/founder-decisions/founder-direction-2026-12-28-business-policies.md`): AI-first support is now the direction to design for, with a person for safety, disputes and financial exceptions in every case. This document is still a proposal, not a requirement.

## 1. The idea in one example

Dana's technician has not arrived. She opens Support and writes "Where is my technician?". The agent reads the state of Dana's own visit and answers "Your visit is booked for today between 1 pm and 3 pm. Your technician has not set out yet." Dana writes "I smell gas". The agent stops answering, shows the approved emergency text, and a person is told.

## 2. What exists today

| Fact | Where |
| --- | --- |
| The support page shows example contact details, says that the line is not open, and links to pages where a person can help themselves | `apps/homeowner/src/app/support/page.tsx` |
| No operation receives a support message, and no conversation is stored | `contracts/api/openapi.yaml` |
| Staff have cases, queues and a timeline to work from | `docs/04-domains/11-operations.md` |
| The approved AI provider sits behind an adapter and is switched off | ADR-0016 |
| No supplier, no hours and no channel for support was chosen | OD-W11-09 |

## 3. What it would answer from

1. **Approved help articles**, each with a version and an owner. The agent answers from an article or says that it does not know. No article exists yet: writing them is most of the work, and they serve people even without an agent.
2. **The signed-in person's own records**, read through the same operations and permissions the app already uses: visit state, request state, payment state, notification choices.

It would not learn from conversations, from other customers, from the internet or from staff notes. "Trained on everything" is read here as "given approved articles to answer from": FD-14 does not let a provider train on customer data.

## 4. What it must never do

| Subject | Rule |
| --- | --- |
| **Safety** | It gives no safety judgement and never says that something is safe. A message that may be about danger shows the approved emergency text, written outside the agent, and goes to a person. When in doubt it counts as danger |
| **Diagnosis and repair** | No diagnosis and no repair instruction. It points to the diagnosis flow |
| **Legal** | No statement about rights, liability, insurance, claims or the meaning of the terms |
| **Money** | No price, refund, credit, compensation or date promised. It may read out what the payment record says |
| **Actions** | It changes nothing: no cancellation, booking, refund or setting. It links to the screen where the person does it. Any later exception is its own requirement |
| **Other people's data** | It reads only what the signed-in person may read, with that person's permission, checked by the server. It names no technician's or neighbour's private details |
| **Pretending** | It always says that it is an AI. It never claims to be a person or to have told one unless that is recorded |

Instructions hidden in a message, a photo or a record are data, not orders. The limits above are held by the server (no permission, no operation), not by asking the model.

## 5. Handing over to a person

- "Talk to a person" is visible in every answer, and the agent never argues against it.
- It hands over by itself on danger, a complaint, an injury, money in dispute, a legal subject, a request about personal data, a second answer that did not help, or when it does not know.
- Handing over opens a staff case with the conversation attached, so that nobody tells the story twice.
- If nobody is working, it says so and says when somebody will be. That needs the hours of OD-W11-09.
- If the provider is down or the spend limit is reached, the page shows the other ways to reach support. Support never depends on the AI.

## 6. Consent and personal data

- People write addresses, health and payment details into a chat. The text goes to a supplier outside Fixora.
- Before the first message, the page says that an AI answers, who receives the text and how long it is kept. Whether that is a notice or a consent is counsel's question.
- Card numbers and similar details are removed before the text leaves Fixora.
- The conversation needs a retention class, a place in the personal-data export and deletion, and a rule for staff who read it.
- The supplier must meet FD-14 statement 7: at most 30 days' retention, never training, US processing, a deletion route. The signed terms (OD-W2-09) come first. Until then only invented conversations are used.

## 7. Cost

No amount is named here, because no price was requested from a supplier. The cost has four parts: the provider (per message, growing with the length of the articles and the conversation), writing and keeping the articles, the staff who take the hand-overs, and checking answers. Needed from the start: a spend limit of its own at the provider, a limit per person and day, a key of its own and an off switch, as ADR-0016 already requires for label reading.

## 8. Decisions an owner must take

| # | Question | Who | Engineering's view |
| ---: | --- | --- | --- |
| 1 | Is an AI agent wanted before the first real customers, or after people have answered the first months? | Owner | After. Real questions show which articles are needed |
| 2 | Who answers when the agent cannot, and in which hours? | Owner (OD-W11-09) | Needed first in either case |
| 3 | Which channel: chat in the app only, or also email and phone? | Owner | Chat in the app, signed in: the server then knows whose records may be read |
| 4 | The diagnosis provider, or another supplier? | Owner, with an ADR | No recommendation: the engineering assistant is a model of that provider (the conflict ADR-0016 names) |
| 5 | How much may it cost each month? | Owner | None proposed |
| 6 | Who writes and approves the articles and the emergency text? | Owner; counsel for the emergency text | One named person |
| 7 | How good must it be before a customer sees it, and who checks? | Owner | A set of invented questions with known answers, and zero wrong answers on safety |
| 8 | Notice or consent, how long conversations are kept, and who may read them? | Counsel, owner | Shortest time that still serves a complaint |
| 9 | Homeowners only, or technicians and contractors too? | Owner | Homeowners first |

## 9. What it depends on

1. The answers to questions 1, 2, 5 and 8, and the signed provider terms.
2. An amendment of the domain specifications: which domain owns a support conversation. Suggested: Operations owns the case, Engagement the messages.
3. Approved articles, and approved emergency text.
4. An evaluation set and the audited rollout of model and prompt versions (as FIX-DIAG-011).
5. A security review for hidden instructions and for reading another person's data.

## 10. A possible order, if it is approved

Each step is useful without the next one.

1. A help page with approved articles and a search. No AI.
2. A support message that opens a staff case. No AI.
3. The agent drafts an answer that a staff member reads and sends.
4. The agent answers customers by itself, first on the subjects where step 3 needed no corrections.

## 11. Next step

None for engineering. If the owners want it, the questions of section 8 go into the founder decision register of the wave that would hold it, and only then are catalog rows written.
