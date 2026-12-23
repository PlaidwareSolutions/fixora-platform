# FIXORA
# Wave 12 Outline: Low-Typing Input

**Status:** Added to the plan at the owner's request, 2026-12-23 (`docs/01-business/founder-decisions/owner-decision-2026-12-23-label-reading-and-voice-input.md`). This file is not a plan of any requirement.
**Rule:** nothing here invents a founder, legal or commercial value or chooses a vendor. Open decisions are `OD-W12-nn` in `founder-decisions-needed.md`.

## 1. What the wave is for

Homeowners and technicians fill the same forms with less typing, in two ways:

1. **Label reading.** Photograph an equipment or part label; the make, model and serial number are filled in.
2. **Voice input.** Press a microphone button and speak; the text, or the form's fields, are filled in. Technicians first, homeowners second.

In both, a person checks the values and saves them. The software never saves for them.

## 2. What exists on `main` (read at `d9b81c2c`)

| Fact | Where |
| --- | --- |
| Label reading is foreseen as a business capability ("show the label"; equipment labels and serial numbers as capture types) and as the use case `ExtractEquipmentIdentity`; no requirement built it | `docs/01-business/holistic-business-capabilities.md` section 7; `docs/02-architecture/day4-target-architecture.md` section 18 |
| The diagnosis prompt does not ask for label text, and the real AI provider is merged switched off | `apps/ai-worker/src/analysis/real-provider/prompt.ts`; FIX-DIAG-007 |
| Homeowners type a model and serial number when adding equipment; the equipment page is read-only | `apps/homeowner/src/components/onboarding/equipment-step-view.tsx` |
| Technicians type maker, model and serial number of a part, and these become technician-confirmed facts of the home | `apps/technician/src/components/parts.tsx`; FIX-SVC-008 |
| Findings, tasks, scope and scope changes are typed | `apps/technician/src/components/` |
| Narration can be recorded with the diagnosis video; its transcription step is built and skipped, because no speech vendor was chosen and the approved AI provider was recorded as taking no audio | `apps/ai-worker/src/media/pipeline.ts`; FIX-DIAG-006 D-8; FIX-DIAG-007 P2-2 |
| The technician app denies camera and microphone on every page; the homeowner app allows them on the capture page only | `apps/technician/src/lib/security-headers.ts`; `apps/homeowner/README.md` |
| The consents are media capture, audio narration, AI training, marketing and waitlist; none covers a technician's voice | FD-14; `domains/customer-identity/src/domain/aggregates/consent-ledger.ts` |

## 3. The nine rows

- **Lane A, label reading:** FIX-DIAG-013 (the server read), then FIX-HO-023 and FIX-TECH-023 (the two screens).
- **Lane B, voice:** FIX-ID-010 (consent), FIX-PLAT-012 (speech to text), FIX-DIAG-014 (a spoken note into form fields), then FIX-TECH-024, then FIX-HO-024.
- **Exit proof:** FIX-VS-013.

## 4. Why label reading goes first

It uses the AI provider the owner already chose (ADR-0016), and every requirement it depends on is DONE. Voice needs a speech vendor, that vendor's terms and spend, and a consent decision with counsel, none of which exists.

## 5. Shared rules

- A read or a dictation is a proposal until a person saves it (Constitution sections 8 and 11).
- Typing always works: offline, without consent, with the provider off, after a failure.
- Label photos and recordings are not kept after the read (OD-W12-03, OD-W12-07).
- Only synthetic photos and speech are used until the provider's terms are signed and the consent wording is approved.
- Fixora recognises no person by voice.

## 6. Not in this wave

Reading labels from a diagnosis video, barcode and warranty lookup, documents and receipts, offline recognition, voice commands or a spoken assistant, and the contractor, Operations and Management screens.
