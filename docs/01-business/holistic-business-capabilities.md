# Fixora Holistic Business Capabilities & Service Blueprint - Expanded Edition

**Purpose:** Preserve the complete detailed capability vision before
decomposing Fixora into systems, applications, services, modules,
workers and infrastructure components.

**Architecture constraint:** Railway.com + Cloudflare.com.

**Guiding principle:** **Design the domain like a large platform.
Implement the first version like a disciplined startup.**

------------------------------------------------------------------------

# Part I - Complete 53-Section Fixora Vision

## 1. What Fixora really is

Fixora should not be thought of simply as a home repair app. At
maturity, it can become a **Home Intelligence + Maintenance + Services
Platform** connecting:

**Homeowners \<-\> Homes \<-\> AI \<-\> Technicians \<-\> Contractors
\<-\> Parts \<-\> Builders \<-\> HOAs \<-\> Manufacturers \<-\>
Warranty/Insurance information \<-\> Payments**

The business can eventually have six major identities:

1.  **Home Intelligence Platform**
2.  **AI Diagnostic & Decision Platform**
3.  **Home Services Marketplace**
4.  **Property Digital Twin**
5.  **Hyper-local Fulfillment Network**
6.  **Home Ownership Operating System**

The long-term customer mindset should become:

> **Anything involving my house starts with Fixora.**

That is broader and more defensible than being remembered only when
something breaks.

## 2. The core business objective

Fixora should progressively answer five questions better than
conventional directories and service marketplaces:

1.  **What is wrong?** - AI + homeowner input + video + property
    history + builder/equipment intelligence.
2.  **What should I do about it?** - DIY, monitor, maintenance, warranty
    route, professional service, urgent service, replacement, etc.
3.  **What should it cost?** - preliminary scope + parts + labor + local
    market information + historical outcomes.
4.  **Who should do it?** - the right verified professional based on
    skill, location, availability, quality and economics.
5.  **What do we now know about this house?** - the outcome becomes part
    of the permanent property intelligence layer.

The fifth question is especially strategic because every completed
interaction can make future diagnosis, maintenance, pricing and
lifecycle engagement better.

## 3. BUSINESS CAPABILITY 1 - Homeowner Identity & Household

**Purpose:** Know who owns or manages the property and who is authorized
to make decisions.

Capabilities include homeowner accounts, household members, multiple
properties, renters/owners, property managers, authorized contacts,
communication preferences, payment-profile references, emergency
contacts and consent/privacy preferences.

Household roles can include owner, spouse, tenant, property manager,
family member, guest and authorized payer.

**Advanced direction:** Similar to profile-based platforms, several
people can share the same home record while receiving different
permissions. Property access and financial authority should not be
assumed to be the same thing.

## 4. BUSINESS CAPABILITY 2 - Property Digital Twin

**Purpose:** Create a continuously improving digital representation of
every property.

Property identity can include address, builder, community, subdivision,
year built, square footage, floors, floor plan, construction type and
renovation history.

Systems can include HVAC, plumbing, electrical, roofing, irrigation,
appliances, security, solar, pool, garage and smart-home systems.

For each piece of equipment, store manufacturer, model, serial number,
installation date, warranty, expected lifespan, maintenance schedule,
repair history, replacement parts, manuals, photos and receipts.

Every Fixora service interaction should add a structured history:

**Problem -\> Diagnosis -\> Scope -\> Technician -\> Parts -\> Cost -\>
Evidence -\> Outcome**

Over time, the Digital Twin becomes the persistent memory of the home.

## 5. BUSINESS CAPABILITY 3 - Home Knowledge Graph

Go beyond a flat property record by connecting the home, builder, floor
plan, systems, equipment, parts, warranties and service outcomes.

Example:

``` text
PROPERTY
  |
  +-- built_by -> BUILDER
  +-- floor_plan -> FLOOR_PLAN
  +-- contains -> HVAC-01
  |                 +-- manufacturer -> Lennox
  |                 +-- installed -> 2022
  |                 +-- repaired -> 2027-03
  |                 +-- uses_part -> Capacitor XYZ
  |
  +-- contains -> WATER_HEATER-01
```

Across many similar homes, Fixora can eventually identify useful
patterns such as common components or recurring failures by
builder/community/equipment cohort. Provenance is essential: template
knowledge and AI inference must not be presented as confirmed facts
about a specific home.

## 6. BUSINESS CAPABILITY 4 - Guided Problem Intake

**Purpose:** Convert an unstructured homeowner complaint into structured
diagnostic evidence.

Instead of only accepting "My AC isn't working," Fixora can ask which
property and system are affected, what is happening, when it started,
whether it is intermittent, whether there are sounds/smells/leaks/error
codes, whether there was a recent repair or weather event, and whether
safety symptoms are present.

Questions should change dynamically based on previous answers, trade,
equipment and property context.

The experience should feel more like a guided diagnostic interview than
a generic service request form.

## 7. BUSINESS CAPABILITY 5 - Video-First Diagnostic Capture

**Purpose:** Make the smartphone camera the first virtual site visit.

The application should guide the homeowner with instructions such as
"move closer," "show the full unit," "show the label," "hold still,"
"turn the thermostat display toward the camera," or "record the sound
for 10 seconds."

Capture types can include video, photos, audio, equipment labels, serial
numbers, error displays and, later, specialized sensor/thermal inputs.

The long-term opportunity is real-time computer-vision guidance during
capture rather than only analyzing a finished upload.

## 8. BUSINESS CAPABILITY 6 - AI Diagnostic Intelligence

Fixora needs a diagnostic intelligence layer rather than a single LLM
call.

Inputs can include:

``` text
Video + images + audio
+ homeowner answers
+ equipment identity
+ builder/property context
+ home service history
+ similar confirmed repair outcomes
+ approved technical documentation
+ safety rules
```

Structured outputs should include likely problem, confidence,
alternative hypotheses, safety classification, additional evidence
needed, likely parts, likely labor, recommended next action, preliminary
scope and preliminary estimate inputs.

A critical capability is the ability to say **"I do not have enough
evidence."** That should trigger recapture, more questions or human
review rather than false certainty.

## 9. BUSINESS CAPABILITY 7 - Safety Intelligence

Safety should be a first-class business capability.

Examples include suspected gas leaks, electrical arcing, smoke/fire,
carbon-monoxide concerns, flooding, structural damage, exposed/high
voltage, refrigerant hazards and unsafe DIY situations.

Normal recommendation flow should be gated by safety screening:

``` text
Problem
  |
Safety screening
  |
  +-- SAFE TO TRIAGE -> continue
  |
  +-- STOP / ESCALATE -> safety workflow
```

AI can assist with detection, but deterministic rules and approved
policies should control critical stop/escalation behavior.

## 10. BUSINESS CAPABILITY 8 - Trust-First Recommendation Engine

Fixora should optimize for the **correct homeowner decision**, not
merely transaction conversion.

Possible outcomes include DIY, no action required, monitor, routine
maintenance, schedule technician, urgent technician, emergency service,
check warranty, contact manufacturer, or replace rather than repair.

A major trust advantage is being willing to say:

> **You do not need to spend money on a technician for this approved
> low-risk issue.**

DIY/no-dispatch recommendations must be limited to approved tasks,
safety prerequisites and policy thresholds.

## 11. BUSINESS CAPABILITY 9 - Scope Intelligence

Diagnosis and scope are different.

Diagnosis might be "failed capacitor." Scope describes the work
required: disconnect power, access condenser, test capacitor, replace
it, verify amperage, restart and validate cooling.

Fixora should represent scope as structured, versioned data. Over time
it can learn reusable scope templates from technician-confirmed repairs
while preserving equipment, jurisdiction and safety differences.

## 12. BUSINESS CAPABILITY 10 - Pricing & Estimate Intelligence

Pricing can become a major data asset.

Inputs may include parts, expected labor duration, trade, geography,
urgency, equipment, historical Fixora jobs, technician minimum ticket
and complexity.

Output should be an expected price range with assumptions and confidence
rather than an unsupported guaranteed quote.

Over time, Fixora can build a statistically informed repair-estimate
capability analogous in concept to an estimate model for property
services - grounded in actual confirmed scopes and outcomes.

## 13. BUSINESS CAPABILITY 11 - Technician Marketplace

Fixora has two marketplace sides:

-   **Demand:** homeowners needing diagnosis, maintenance or repair.
-   **Supply:** qualified technicians capable of fulfilling that demand.

Technician profiles should capture trades, skills, certifications,
licenses, equipment experience, service areas, schedule, minimum ticket,
preferred jobs, excluded jobs, performance, response rate, cancellation
rate, rework rate and customer quality signals.

The marketplace should optimize for successful completion and trust, not
merely proximity.

## 14. BUSINESS CAPABILITY 12 - Technician Trust & Credentialing

Treat technician qualification as a continuously evaluated capability.

Support identity verification, business verification, licensing,
insurance, background checks where approved, training, service
standards, terms acceptance, credential expiration, periodic
re-verification, quality monitoring and complaint history.

Eligibility should be computed dynamically. For example:

``` text
Technician = ACTIVE
Insurance = EXPIRED
=> ELIGIBLE_FOR_NEW_JOBS = FALSE
```

This avoids relying on manual updates scattered across the platform.

## 15. BUSINESS CAPABILITY 13 - Marketplace Matching

Matching should eventually consider skill fit, distance, availability,
equipment experience, job preference, quality, acceptance probability,
route efficiency, customer preference and price compatibility.

Initially, deterministic scoring is sufficient and easier to audit.

Later, machine learning can help predict which qualified technician is
most likely to accept and successfully complete a specific job - while
policy and hard eligibility rules remain authoritative.

## 16. BUSINESS CAPABILITY 14 - Hyper-Local Density Intelligence

The objective is not simply "many technicians across Houston." It can be
more valuable to have a smaller number of excellent technicians covering
a dense local area very well.

Measure jobs per ZIP/spatial cell, jobs per square mile, jobs per
technician/day, drive time/job, utilization, time-to-service and
demand/supply ratio.

This becomes a marketplace control system: Fixora can decide where to
acquire demand, where to recruit supply and when a new neighborhood is
ready to open.

## 17. BUSINESS CAPABILITY 15 - ETA, Routing & Location

The homeowner should be able to see assigned, en route, ETA and arrived
states. The technician should see route and next-job context. Operations
should see service-zone pressure and technician distribution.

As density increases, Fixora can batch work geographically so a
technician completes several jobs within one community rather than
crossing the metro area repeatedly.

Location tracking must be purpose-limited, permissioned and retained
only as necessary for operations and safety.

## 18. BUSINESS CAPABILITY 16 - Scheduling

Scheduling should account for customer availability, technician
availability, expected job duration, travel time, parts availability,
emergency priority, working hours and service zones.

As the platform matures, Fixora should intelligently propose slots
because a qualified technician is already expected to be nearby, not
simply because a calendar cell is empty.

## 19. BUSINESS CAPABILITY 17 - Work Order Management

Every service request should become a controlled workflow:

``` text
Diagnosis
-> Estimate
-> Customer accepts
-> Match
-> Technician accepts
-> Schedule
-> Arrival
-> Validate scope
-> Customer approval
-> Work
-> Evidence
-> Completion
-> Payment
-> Review
-> Digital Twin update
```

Transitions should be explicit, server-validated and auditable.
Exception states such as cancellation, no technician available, safety
escalation, payment failure, dispute, refund and claim should be modeled
deliberately.

## 20. BUSINESS CAPABILITY 18 - Scope Change Management

Scope changes are essential to preventing disputes.

If a technician discovers materially different work on site, the
platform should create a digital change order:

``` text
Technician proposes change
  -> revised scope
  -> revised price
  -> evidence
  -> customer approval
  -> work proceeds
```

Additional work should not silently proceed outside approved policy.
Scope versions and customer acceptance should remain auditable.

## 21. BUSINESS CAPABILITY 19 - Proof of Work

Service completion should be supported by evidence rather than only
verbal claims.

Evidence can include before/after photos or video, work performed, parts
installed, part/serial numbers, readings/measurements and technician
notes.

This improves customer trust, dispute handling, workmanship review,
Digital Twin quality and future AI evaluation.

## 22. BUSINESS CAPABILITY 20 - Payments

Fixora needs marketplace-grade commerce.

Customer capabilities can include payment authorization, capture,
receipts, refunds, disputes and future tips if approved.

Technician capabilities can include payment onboarding, payout, payout
status, holds, adjustments and tax-related information where applicable.

Fixora needs platform-fee accounting, processor fees, refunds,
chargebacks, adjustments and reconciliation.

Merchant-of-record treatment, take rate, payout timing and related
legal/accounting choices remain explicit founder decisions rather than
technical defaults.

## 23. BUSINESS CAPABILITY 21 - Warranty Intelligence

Fixora should understand manufacturer warranties, builder warranties,
installer warranties, Fixora workmanship warranties and extended
warranties when reliable data is available.

A useful experience could be:

> "Your water heater appears to be approaching the end of the recorded
> manufacturer warranty. Consider verifying coverage and completing a
> health check."

Fixora should provide advisory information and source/provenance, not
make authoritative insurance or warranty coverage determinations.

## 24. BUSINESS CAPABILITY 22 - Parts Intelligence

Once Fixora knows the home, equipment and probable issue, it can
eventually determine likely part number, compatibility, local
availability, price, substitutes and warranty status.

Long-term flow:

``` text
AI / technician diagnosis
  -> likely part
  -> technician assigned
  -> compatible inventory located
  -> part reserved nearby
  -> technician pickup
  -> improved first-time fix
```

This creates potential integration value with supply houses and
manufacturers.

## 25. BUSINESS CAPABILITY 23 - Contractor / Technician App

The technician experience should resemble a professional
field-operations application rather than a lead list.

Home screen: available jobs, scheduled jobs, today's route, earnings,
messages and performance/account alerts.

Job screen: customer problem, structured intake, AI assessment, video,
equipment context, probable parts, scope, expected duration, payout and
distance.

During job: en route, arrived, confirm diagnosis, confirm/change scope,
request customer approval, capture evidence, record parts/readings and
complete.

## 26. BUSINESS CAPABILITY 24 - Homeowner App

The homeowner experience should combine service access with a persistent
home record.

Dashboard examples:

``` text
My Home
HVAC            Good
Water Heater    Maintenance Due
Electrical      Good
Roof            Inspection Due
Irrigation      Repair Pending
```

Primary actions include Diagnose a Problem, Ask Fixora, Book
Maintenance, View Home, Service History, Warranties, Upcoming
Maintenance, Approve Scope Changes, Track Technician and Pay/Review
Service.

## 27. BUSINESS CAPABILITY 25 - Fixora AI Home Assistant

The AI Home Assistant can become a primary interface over the Digital
Twin and service platform.

A homeowner could ask, "Why is my electric bill suddenly high?" Fixora
can combine home size, HVAC identity, recent service, weather context
and maintenance history to provide a grounded answer and recommend next
evidence or action.

The assistant should retrieve from trusted property/service data and
clearly separate confirmed facts from inference.

## 28. BUSINESS CAPABILITY 26 - Predictive Maintenance

Fixora can evolve through three stages:

``` text
Reactive repair
  -> Preventive maintenance
  -> Predictive maintenance
```

Examples include identifying an aging water heater with repeated related
service events or recognizing that a component is entering a
historically common failure window.

Predictive recommendations should be evidence-based, calibrated and
presented as risk/maintenance guidance rather than certainty.

## 29. BUSINESS CAPABILITY 27 - Maintenance Plans / Membership

A recurring Fixora Home membership could eventually include annual
inspections, priority dispatch, reduced service fees, maintenance
reminders, Digital Twin features, AI diagnosis, preferred pricing or
other validated benefits.

This is a business-model hypothesis to test rather than assume.
Architecturally, commerce should support subscriptions and entitlements
without forcing membership into the MVP.

## 30. BUSINESS CAPABILITY 28 - Builder Intelligence Platform

Builders can become a B2B customer or distribution channel.

Potential services include warranty requests, resident support,
post-closing issues, common defect analytics, technician dispatch and
property history.

With sufficient validated data, Fixora may identify recurring patterns
across a builder/community/equipment cohort. This intelligence should be
statistically and operationally validated before being presented as a
defect claim.

## 31. BUSINESS CAPABILITY 29 - HOA / Community Platform

HOAs and communities can become distribution and operations partners.

Potential services include preferred repair networks, community
maintenance days, resident benefits, bulk inspections, emergency
coordination and community-level operational analytics.

This is especially attractive because it can create demand density and
reduce customer acquisition cost.

## 32. BUSINESS CAPABILITY 30 - Manufacturer Ecosystem

Manufacturers may eventually provide equipment catalogs, manuals, parts
diagrams, warranty data, authorized repair information and error-code
databases.

Fixora can use these sources to improve equipment identification,
guidance, parts compatibility and warranty routing, subject to licensing
and data-use agreements.

## 33. BUSINESS CAPABILITY 31 - Supply-House Integration

Supply houses can support both technician acquisition and parts
fulfillment.

Future integrations may include parts inventory, price, compatibility,
reservation and pickup location.

This can connect diagnosis to fulfillment and improve first-time fix
rates while creating strategic relationships with local trade
ecosystems.

## 34. BUSINESS CAPABILITY 32 - Reputation & Trust Engine

Do not reduce quality to a star rating.

Internal trust and ranking can incorporate completion rate, rework,
customer rating, scope accuracy, price variance, cancellation, safety
issues, complaint severity, credential status and response time.

External presentation should remain understandable and fair; opaque
internal scores should not be treated as unquestionable truth.

## 35. BUSINESS CAPABILITY 33 - Fraud & Abuse Detection

As the marketplace grows, detect fake jobs, payment fraud,
technician/customer collusion, duplicate claims, suspicious refunds,
repeated cancellation patterns, account takeover and manipulated
evidence.

Risk controls should use signals from identity, payments, device/session
behavior, job history, location and service evidence while preserving
appropriate privacy and review processes.

## 36. BUSINESS CAPABILITY 34 - Customer Support & Service Recovery

Support should see a single case timeline covering customer, property,
issue, AI result, technician, messages, scope, changes, evidence,
payment, complaint, refund and claim.

Service recovery should be integrated with growth: a customer with an
unresolved poor experience should not receive an inappropriate
promotional campaign.

## 37. BUSINESS CAPABILITY 35 - Communications Platform

Centralize email, SMS, push, in-app chat, technician/customer messaging
and operations messaging.

The platform should support templates, delivery status, retries,
preference enforcement and message classification.

Where practical, personal contact details should be protected; masked
calling/texting can be considered later if justified.

## 38. BUSINESS CAPABILITY 36 - Reviews & Quality

After service, customers can review the experience and technicians can
provide internal feedback about job conditions.

Measure outcome, professionalism, accuracy, timeliness, communication
and rework.

The actual repair outcome also evaluates the AI:

``` text
AI predicted X
Human reviewer concluded Y
Technician found Z
Final repair/outcome = W
```

That feedback loop is essential to improving diagnostic quality.

## 39. BUSINESS CAPABILITY 37 - Experimentation Platform

Build the ability to run controlled experiments rather than hard-code
every product assumption.

Potential experiments include onboarding, video instructions, estimate
presentation, booking flow, technician offers, pricing, membership,
notifications and campaign messages.

Experiments should optimize for meaningful outcomes - safe completion,
customer satisfaction and economic contribution - not only clicks.

## 40. BUSINESS CAPABILITY 38 - Personalization

The homeowner experience should eventually adapt to property, equipment,
age, history, season, climate and prior behavior.

Instead of entertainment recommendations, Fixora can personalize
maintenance, diagnostic prompts, home-health insights, service timing
and educational content.

Personalization should remain explainable enough to avoid surprising or
inappropriate outreach.

## 41. BUSINESS CAPABILITY 39 - Recommendation & Ranking

Recommendation becomes a shared platform capability.

Potential ranking targets include technicians, appointment slots,
recommended actions, parts, maintenance tasks and educational/DIY
content.

Over time, shared ranking primitives can prevent each product area from
creating incompatible scoring logic, while hard eligibility and safety
policies remain separate and authoritative.

## 42. BUSINESS CAPABILITY 40 - Search

Universal search becomes important for operations and users.

Operations may need to search customer, address, property, technician,
contractor, work order, payment, equipment serial number, part number
and complaint.

Technicians may search documentation and jobs. Homeowners may search
their own service and equipment history.

Search permissions must follow the underlying domain authorization
rules.

## 43. BUSINESS CAPABILITY 41 - Geospatial Intelligence

Geospatial intelligence should be a shared capability, not hidden inside
dispatch.

Represent service zones, technician positions when operationally
necessary, properties, travel estimates, density, supply gaps and demand
heat maps.

Spatial cells can eventually support marketplace planning, campaign
eligibility, density metrics and expansion decisions.

## 44. BUSINESS CAPABILITY 42 - Event Platform

Every important action should create a stable business event, for
example:

``` text
CASE_CREATED
VIDEO_UPLOADED
AI_ANALYSIS_COMPLETED
SAFETY_ESCALATED
ESTIMATE_CREATED
CUSTOMER_ACCEPTED
TECHNICIAN_MATCHED
JOB_ACCEPTED
TECHNICIAN_ARRIVED
SCOPE_CHANGED
CUSTOMER_APPROVED
JOB_COMPLETED
PAYMENT_CAPTURED
PAYOUT_RELEASED
REVIEW_RECEIVED
```

Events can drive notifications, analytics, Digital Twin updates,
campaign eligibility, AI evaluation, risk checks and integrations.

Fixora does **not** need Kafka on Day 1. It does need clear event
contracts and reliable publishing semantics from Day 1.

## 45. BUSINESS CAPABILITY 43 - Policy Engine

Rules such as insurance minimums, background-check requirements, DIY
eligibility, AI confidence thresholds, payout holds, review periods,
cancellation fees and technician suspension thresholds should not be
scattered through application code.

Model policy explicitly:

``` text
Policy
  +-- jurisdiction
  +-- service zone
  +-- trade
  +-- effective date
  +-- rule
  +-- value
```

This lets Fixora evolve business and risk rules without repeatedly
redesigning workflows.

## 46. BUSINESS CAPABILITY 44 - Configuration & Feature Flags

Feature activation is related to policy but different.

Examples:

``` text
DIY_RECOMMENDATIONS
Houston / Plumbing = ON
Houston / Electrical = OFF
```

or:

``` text
AUTO_DISPATCH
Community A = ON
Community B = OFF
```

Feature flags allow safe rollout, experiments, pilot isolation and rapid
rollback without confusing product configuration with legal/business
policy.

## 47. BUSINESS CAPABILITY 45 - Analytics & Decision Intelligence

Fixora needs three analytical layers.

**Operational analytics:** what is happening now - jobs waiting,
technicians available, AI review queue, safety escalations, payment
failures.

**Business analytics:** are we making money - GMV, revenue,
margin/contribution, CAC, repeat rate, utilization, refund/rework.

**Strategic intelligence:** where should we expand, which
trades/communities are healthy, where is supply constrained, which
equipment/builders create useful intelligence, and which growth programs
improve both outcomes and economics.

## 48. BUSINESS CAPABILITY 46 - AI Operations / Model Governance

Because AI is central, Fixora must track model, prompt version, inputs,
outputs, confidence, latency, cost, human override, technician result
and safety incidents.

This allows controlled comparison of models and prompts without blindly
changing production behavior.

Model governance should support evaluation datasets, rollout/rollback,
policy compatibility and post-service ground-truth comparison.

## 49. BUSINESS CAPABILITY 47 - Data Platform

Fixora will accumulate valuable property, diagnostic, service,
marketplace, pricing, quality and geospatial datasets.

Transactional systems should remain optimized for reliable operations.
Over time, events and change pipelines can feed analytical storage and
ML/evaluation workflows so heavy analysis does not compromise the
production database.

Data access should be purpose-limited and governed by privacy, retention
and consent.

## 50. BUSINESS CAPABILITY 48 - External Integration Platform

Long-term Fixora should expose controlled integrations to builders,
HOAs, property managers, manufacturers, warranty-related partners,
supply houses and smart-home ecosystems where appropriate.

An external API/webhook platform can become a business capability of its
own.

Partners should integrate through stable contracts rather than direct
access to internal databases.

## 51. BUSINESS CAPABILITY 49 - Operations Automation

As volume increases, AI and rules can assist operations:

-   identify cases safe for automatic progression;
-   flag expiring technician credentials;
-   predict appointment/SLA risk;
-   flag unusually large scope changes;
-   identify repeated failed repairs;
-   summarize complex case timelines;
-   recommend the next operational action.

Automation should be bounded by policy, confidence and auditability,
with manual fallback for exceptions.

## 52. BUSINESS CAPABILITY 50 - Autonomous Home Maintenance

The long-range vision moves from:

> **Tell us when something breaks**

to:

> **Fixora helps manage the health of your home.**

A mature Fixora can know what is installed, what condition it is in,
what has failed, what may fail, what maintenance is due, who should
service it, what parts may be needed, what it should approximately cost
and when it should happen.

With homeowner approval, the platform can proactively propose the next
useful action rather than waiting for a failure.

## 53. What Railway + Cloudflare means for this vision

The long-term vision does not require abandoning the Railway +
Cloudflare constraint.

**Cloudflare-oriented responsibilities** - DNS and edge routing -
WAF/security controls - CDN/caching where appropriate - Turnstile/bot
protection - R2 private object storage for videos, photos, evidence and
documents - signed/controlled media delivery - selected edge/stateful
real-time capabilities later, when justified

**Railway-oriented responsibilities** - core transactional
APIs/application services - PostgreSQL - Redis/queue infrastructure
where selected - background workers - media/AI processing workers -
notification jobs - scheduled jobs - payment/reconciliation workers -
internal service networking - development/staging/production
environments

The working responsibility split is:

> **Cloudflare = edge, protection and media-oriented platform
> capabilities.**

> **Railway = core transactional business platform, data stores, workers
> and scheduled processing.**

The scale strategy should be to preserve clean domain boundaries and
event contracts while starting with a small number of deployable
applications/modules. High-scale or operationally independent domains
can be extracted later when traffic, team size or failure isolation
justifies it.

------------------------------------------------------------------------

# Detailed Addendum - Growth, Lifecycle Engagement & Marketplace Demand Orchestration

The 53-section catalog above describes the broad Fixora vision. The
following expands the campaign/demand concepts because they materially
affect the future architecture.

## A. Seasonal Maintenance Campaigns

Fixora should understand maintenance seasonality and personalize
outreach using the actual property record. Rather than sending a generic
"schedule AC maintenance" blast, it can use equipment identity, last
service date, maintenance interval and season.

Examples include spring HVAC/irrigation preparation, summer cooling
checks, fall heating/water-heater checks and winter freeze preparation.

## B. Warranty Pre-Expiration Checks

When a recorded equipment warranty is approaching expiration, create
lifecycle events at configurable windows such as 90/60/30 days. Eligible
homeowners can receive an advisory reminder to verify coverage and
consider an inspection.

The warranty date, source and confidence/provenance should be visible.
Fixora should not claim that a specific repair is covered.

## C. Nearby-Technician Opportunity Campaigns

When a qualified technician already has a booking in a neighborhood and
has open capacity, the demand engine can search for eligible nearby
homeowners with relevant maintenance due, deferred cases or lifecycle
opportunities.

Example:

``` text
TECHNICIAN_BOOKED
  -> identify trade + route + open capacity
  -> find nearby eligible demand
  -> apply consent/suppression/contact-frequency rules
  -> send neighborhood opportunity
  -> attribute incremental booking
```

No communication should reveal another customer's identity, address or
job.

## D. Neighborhood Service Days

Fixora can deliberately create dense service blocks with HOAs, builders,
resident ambassadors or community partners.

Examples: - AC Maintenance Day - Water Heater Inspection Day -
Irrigation Startup Week - Freeze Readiness Program - 11-Month Builder
Warranty Check

The purpose is to combine customer convenience with route density and
technician utilization.

## E. Technician Capacity Campaigns

Demand generation can begin from supply. If a high-quality technician
has a known block of available time, Fixora can identify useful local
opportunities rather than waiting for organic demand.

This should use technician skill, service zone, available hours, nearby
property needs, deferred jobs, maintenance due and warranty events.

## F. Deferred Repair Re-engagement

A homeowner who viewed an assessment or estimate but did not book can
enter a measured lifecycle sequence. Re-engagement should become more
relevant over time, not simply more frequent.

A nearby specialist or neighborhood service day can be a better reason
to re-engage than a generic "don't forget to book" message.

## G. Maintenance-Due Campaigns

Each maintainable system/equipment record can track last maintenance,
recommended interval, next due date, risk/importance and seasonality.

This turns the Digital Twin into a home maintenance calendar.

## H. Equipment Age Campaigns

When an asset enters a configured lifecycle band, Fixora can offer
inspection or replacement planning. Wording should communicate age/risk
context without implying inevitable failure.

## I. Repair Pattern Campaigns

If validated data shows a meaningful recurring issue in a defined
builder/community/equipment cohort, Fixora may offer an advisory check
to similarly situated homes.

This requires minimum sample sizes, statistical/technical review,
provenance and non-alarmist messaging.

## J. Weather-Triggered Campaigns

Forecast or observed events such as freezes, extreme heat, storms, heavy
rain or hail can trigger education and appropriate service opportunities
for affected geographies.

Trust-first messaging should lead with useful self-checks and only
recommend service when justified.

## K. Post-Event Inspection Campaigns

After a storm, freeze, flood-risk event or extended outage, Fixora can
guide homeowners through a self-check and escalate to inspection only if
symptoms or risk justify it.

## L. Predictive Maintenance Campaigns

As outcome data improves, Fixora can identify maintenance windows based
on equipment cohort, age, climate and service history.

Predictive guidance should remain probabilistic and calibrated.

## M. Open-Capacity / Last-Minute Offers

An appointment cancellation can create a new capacity event. The growth
engine can search nearby eligible demand and offer the newly available
slot.

This is marketplace capacity recovery, not merely a discount blast.

## N. Technician Acquisition Campaigns

Recruit supply based on actual shortages. Messaging can state that
Fixora is accepting qualified professionals in a specific trade/service
area because demand exists there.

## O. Technician Reactivation

When a previously good technician becomes inactive while relevant local
demand exists, Fixora can surface matching opportunities and ask whether
availability/preferences have changed.

## P. Technician Opportunity Alerts

Technicians can opt into alerts such as jobs near me, jobs tomorrow,
jobs matching equipment expertise, or jobs near my existing route.

## Q. Technician Referral Program

High-quality technicians can refer other professionals. Incentives, if
used, should be based on meaningful activation/completion rather than
low-quality signups.

## R. Homeowner Referral Program

After a successful service, homeowners can refer neighbors. Hyper-local
referrals can reinforce density, especially when a technician remains in
the area.

## S. HOA / Community Campaigns

HOAs can sponsor or distribute maintenance programs, resident benefits
and neighborhood service days. This can lower acquisition cost and
improve density.

## T. Builder Campaigns

A builder could offer an 11-month warranty-oriented home check or
structured post-closing support. This can create homeowner value,
builder intelligence and an early Digital Twin.

## U. Service Recovery Suppression

A customer with a low rating, complaint, open claim or unresolved
service problem should enter service recovery and be suppressed from
inappropriate promotional campaigns until the issue is resolved.

## V. Customer Lifecycle Engine

``` text
Visitor
-> Registered
-> Property Created
-> First Diagnosis
-> First Booking
-> First Completed Service
-> Repeat Customer
-> Maintenance Customer
-> Member
-> Advocate
```

Campaign eligibility and objectives should change by lifecycle stage.

## W. Technician Lifecycle Engine

``` text
Lead
-> Applicant
-> Verification
-> Approved
-> Activated
-> First Job
-> Regular Technician
-> High Performer
-> Preferred Technician
```

Supply communications should similarly adapt to stage.

## X. Campaign Orchestration Engine

A campaign definition should include audience, trigger, eligibility,
suppression, channel, template, offer, timing, frequency cap,
experiment, goal, attribution and measurement window.

Example:

``` text
Campaign: HVAC_NEIGHBORHOOD_CAPACITY

Trigger:
  Qualified HVAC technician has nearby open capacity

Audience:
  Homes in configured radius/cell
  HVAC exists
  Maintenance due OR deferred HVAC case OR relevant lifecycle event

Suppress:
  Existing HVAC booking
  Recent promotional contact
  Open complaint/service recovery
  Opt-out

Channel:
  Push -> SMS -> Email, according to preference

Goal:
  Incremental nearby completed booking with positive contribution
```

## Y. Event-Driven Campaigns

Useful triggers include EQUIPMENT_ADDED, WARRANTY_EXPIRING,
MAINTENANCE_DUE, DIAGNOSIS_ABANDONED, ESTIMATE_NOT_ACCEPTED,
TECHNICIAN_BOOKED, TECHNICIAN_CAPACITY_AVAILABLE, APPOINTMENT_CANCELLED,
JOB_COMPLETED, CUSTOMER_RATED, WEATHER_ALERT and PROPERTY_ANNIVERSARY.

## Z. Audience / Segmentation Engine

Dynamic audiences can combine customer permission, geography,
property/equipment state, service history and marketplace state.

Example:

``` text
Homeowners
WHERE community = "Aliana"
AND equipment.type = "HVAC"
AND maintenance_due = true
AND marketing_consent = true
AND no_open_HVAC_job = true
```

## AA. Contact Policy / Frequency Management

Centralize whether a person can be contacted, why, through which channel
and how recently. Distinguish transactional, safety, lifecycle and
promotional communication.

## AB. Communication Preference Center

Homeowners should be able to control service updates, maintenance
reminders, warranty reminders, neighborhood opportunities, promotions
and home alerts across email/SMS/push. Technicians need equivalent
controls.

## AC. Offer & Promotion Engine

Support configurable neighborhood discounts, first-service offers,
maintenance bundles, referral credits, membership benefits and
capacity-based offers without embedding them in campaign code.

## AD. Attribution

Track the acquisition/engagement source that led to a booking and
completed service: seasonal campaign, search, HOA QR code, referral,
warranty reminder, technician-nearby alert, etc.

Measure revenue and, more importantly, incremental contribution and
density impact.

## AE. Experimentation

Campaign experiments should optimize for useful completed service,
customer satisfaction and economic contribution rather than opens/clicks
alone.

## AF. Marketing AI

AI can assist message drafting, personalization and summarization after
business rules determine eligibility. An LLM should not independently
choose whom Fixora is legally or operationally allowed to contact.

## AG. Neighborhood Demand Engine

Continuously combine demand forecast, active technician supply, open
capacity, maintenance opportunities, deferred cases and
warranty/lifecycle events by geography.

This creates a direct link:

**Demand generation \<-\> Supply availability**

## AH. Home Health

A future homeowner view can show system-level health such as HVAC Good,
Plumbing Good, Electrical Attention, Roof Inspection Due and Water
Heater Aging.

This creates engagement even when nothing is broken.

## AI. Home Timeline

A chronological timeline can show diagnoses, DIY resolutions,
maintenance, technician services, installed parts, warranty milestones
and future maintenance.

## AJ. Home Maintenance Autopilot

With explicit homeowner approval, Fixora can monitor equipment,
maintenance schedules, warranty dates, season, weather, service history
and technician availability, then propose the next useful action.

Example:

> Your fall HVAC maintenance is due. Your preferred technician will be
> in your neighborhood October 12 and has an available slot. Would you
> like to book it?

------------------------------------------------------------------------

# Consolidated Business Domain Map

The detailed capabilities above roll up into these 13 business domains:

  -----------------------------------------------------------------------
  \#                      Domain                  Primary responsibility
  ----------------------- ----------------------- -----------------------
  1                       Customer & Identity     Users, households,
                                                  authorization, consent

  2                       Home Intelligence       Property Digital Twin,
                                                  equipment,
                                                  builder/warranty
                                                  intelligence

  3                       Diagnosis & AI          Intake, video, AI,
                                                  safety,
                                                  recommendations,
                                                  estimates

  4                       Marketplace Supply      Contractors,
                                                  technicians,
                                                  credentials,
                                                  availability

  5                       Marketplace Fulfillment Matching, dispatch,
                                                  scheduling,
                                                  routing/location

  6                       Service Execution       Work orders, scope
                                                  changes, evidence,
                                                  completion

  7                       Commerce                Pricing, payments,
                                                  payouts, refunds,
                                                  memberships

  8                       Trust & Risk            Policy, safety, fraud,
                                                  disputes, claims,
                                                  compliance

  9                       Engagement              Messaging, reviews,
                                                  referrals, preferences

  10                      Growth & Demand         Campaigns, lifecycle,
                          Orchestration           neighborhood demand,
                                                  offers, attribution

  11                      Operations              Command center,
                                                  support, exceptions,
                                                  service recovery

  12                      Intelligence Platform   Events, analytics,
                                                  experimentation, AI/ML,
                                                  geospatial intelligence

  13                      Ecosystem Platform      Builders, HOAs,
                                                  manufacturers, supply
                                                  houses, external APIs
  -----------------------------------------------------------------------

# Next Architecture Exercise

For each domain, the next phase should define:

1.  Data it owns.
2.  Business operations it owns.
3.  State machines it owns.
4.  Events it publishes.
5.  Events it consumes.
6.  Synchronous APIs it requires.
7.  Asynchronous work it performs.
8.  Real-time requirements.
9.  Consistency and transaction requirements.
10. Security and privacy requirements.
11. Scale characteristics.
12. Failure handling and manual fallback.

Only after this mapping should Fixora decide the number of deployable
apps, services, workers, databases, queues and Cloudflare components.

A likely starting direction remains a **small number of deployable
applications with strong internal domain modules**, with clean seams for
later extraction.
