# Counsel Annex: Licensing, Insurance and Contractor Classification (Texas)

| Record | |
| --- | --- |
| Prepared | 2026-11-08 |
| For | The founder's outside counsel (Texas; supplements the Counsel Brief of 2026-11-02/08) |
| From | Fixora engineering, for the founder |
| Purpose | Four questions about putting licensed trade technicians on the platform, separate from the privacy brief because they may sit with a different practice area (licensing, insurance, employment). |
| Status | Questions only. Nothing here is a legal conclusion. Fixora's systems fail closed on every one of these values until they are answered. |

## Context in three lines

1. Fixora is a home-services marketplace launching in Fort Bend County, Texas (Richmond-area pilot, ZIP codes 77406 and 77407). Contractor companies onboard technicians; the platform verifies credentials and insurance before anyone becomes eligible for work.
2. The onboarding machinery is built and merged. It refuses to activate any technician until the required-credential list, insurance minimums and background-check rules are supplied as governed values; no number or list below is invented by engineering.
3. No real technician exists yet. These answers are needed before the first real contractor onboards, which precedes the paid pilot.

## The four questions

### A-1. Contractor legal classification (register OD-W3-01, founder decision FD-05)

Fixora's model is marketplace-style: contractor companies (and their technicians) perform the work; Fixora provides diagnosis, matching, scheduling and payment rails. What classification risks (employee/independent-contractor, agency, implied warranty of the work) follow from this model in Texas, and what terms in the contractor agreement, customer terms and product behaviour (for example, who sets prices, who supervises work) keep the classification clean?

### A-2. Required licences and credentials by trade (register OD-W3-02, FD-06)

For the pilot trades (HVAC, plumbing, electrical — the final trade list is the founder's), which licences or registrations does Texas require per TRADE and per PERSON (for example TDLR ACR licences for HVAC technicians vs. the contractor's company licence; TSBPE plumber licence classes; TDLR electrician classes)? May a registered technician work under a licensed contractor's supervision, and does Fixora need to verify the person's credential, the company's, or both? Does any supported trade lawfully require no licence, and what written proof should Fixora keep for each verification?

### A-3. Insurance minimums and additional-insured status (register OD-W3-03, FD-07, with the founder's broker)

What liability insurance (type and minimum limits) should Fixora require of a contractor company before its technicians enter customer homes — general liability, workers' compensation or occupational accident, auto? Should Fixora be named additional insured on the contractor's policy, and should Fixora itself carry a programme policy for the marketplace? The system stores carrier-agnostic policy records with effective and expiry dates; it needs the minimums and the proof standard (certificate of insurance vs. carrier verification).

### A-4. Retention of credential, insurance and background-check documents (register OD-W3-09, FD-14 follow-up F-4)

How long must or may Fixora keep licence documents, insurance certificates and background-check outcomes, during a technician's engagement and after they leave, and does anything require earlier deletion? Today the system keeps everything and deletes nothing (the same safe default counsel saw in the privacy brief); technicians are also account holders, so the privacy brief's deletion questions apply to them too.

## What Fixora asks counsel to return

1. For A-1: the classification risks and the contract/product constraints that control them.
2. For A-2: the per-trade credential list for the pilot trades (this becomes the governed value behind OD-W3-02).
3. For A-3: with the broker, the insurance requirement list (types, limits, additional-insured, proof standard) — the governed value behind OD-W3-03.
4. For A-4: retention periods for the three document classes — the governed value behind OD-W3-09.

Each answer is recorded as a founder decision and wired into the governed configuration; nothing activates a technician until then.
