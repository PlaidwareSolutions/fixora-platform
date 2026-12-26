# FIX-PLAT-012 - Implementation Plan (speech to text for forms), Part 1

**Requirement:** `docs/requirements/wave-12/FIX-PLAT-012.md` (Wave 12, sequence 05, P1, owner `platform`). **Review tier: HIGH** (an external provider would receive a person's voice).
**Branch:** `req/FIX-PLAT-012-dictation-route`, on `req/FIX-ID-010-voice-consent`, from `main` at `75829c44e`.
**Status of this plan:** Phase 1 only, for Part 1 (the half without a vendor). **Nothing is built: the start is blocked.** Everything below was read in the code, not run.

## 1. Why the build does not start

`docs/execution/wave-12/execution-sequence.md` lets the no-vendor half start "once OD-W12-06 is decided and FIX-ID-010 is DONE". Neither is true. The full reasoning, the one source that can be read the other way, and what opens the start are in `docs/implementation/FIX-ID-010-plan.md`, section 1.

A new consent key is also this route's only gate on a person's voice. Built first, the route would have to borrow `audio_narration`, which was written for another purpose.

## 2. Facts read on `main`

- Label reading (FIX-DIAG-013) has the shape this route needs, and its pipeline parts are not tied to labels: a route in `exclusive` mode, a check before the body is received, a body limit of its own, a rate limit, a bound on requests at once, a time limit for the outside call, and one error the client does not repeat once the paid call has started.
- The media pipeline of `apps/ai-worker` declares `TranscriptionProvider`. It takes a signed read link to a stored file, and answers text and a confidence, or empty text for silence. Its only implementation is a fake.
- `platform/adapters` has the provider failure codes and a scripted fake that only tests may import.
- An API request has a deadline in all, and receiving the body counts towards it (G-DIAG-013-1 is the same problem for photos).
- The technician app denies the microphone on every page; the homeowner app allows it on the capture page only.

## 3. Proposed decisions (none adopted)

| # | Decision | Proposed | Rejected |
| --- | --- | --- | --- |
| D-1 | Where the port lives | A new package, `platform/speech`: the port, the judgement of an answer and the operation. The route and its composition are in `apps/api` | A business domain: there is no business record |
| D-2 | One port for both uses | The shared port takes the sound itself, held in memory. The pipeline keeps its `TranscriptionProvider`, which in Part 2 becomes a thin wrapper that fetches its stored file and calls the shared port. Narration transcripts stay switched off, a separate decision | Giving dictation a stored file and a link, against OD-W12-07 |
| D-3 | What the port answers | `unknown`, judged by the operation: text, no speech, or failed. Empty text is "no speech". A missing or wrong field, characters that are refused, or a time-out is a failure, never empty text | A typed answer the adapter vouches for |
| D-4 | The sound format | One: uncompressed mono WAV at 16 kHz and 16 bits. The server then knows the exact duration from the bytes (32,000 a second), and only the samples are passed on, under a header the server writes. The apps convert what the browser recorded | The browsers' own compressed formats: they differ, and the server would need a decoder or have to trust a stated duration |
| D-5 | Order of checks | Sign-in, permission, consent, provider composed, rate limit, all before the body is received; then size, format, duration, consent again, and the send. An unanswered check refuses | Checking once: a withdrawal during the upload would be missed |
| D-6 | Who may ask | A permission of its own, held by the homeowner and technician roles. The person asks for themselves only: the request names no other person, home or job, and the answer goes to nobody else | Borrowing the consent or media permission |
| D-7 | Nothing kept | The operation is given no store, database, event sink or logger. The route is `exclusive`, so no answer is stored for a replay. One audit row: who, when, outcome. Two metrics by outcome. Never text, sound, duration or size | A replaying route, which would store the text |
| D-8 | One attempt | The contract marks the operation as not repeated, and the route answers one non-retryable error after the send, as label reading does | A rule in each app |
| D-9 | Off | No provider can be named in Part 1: the setting has one value, `none`. The scripted fake is test support, which the lint rule keeps out of the shipped code. Everywhere the answer is "not available", and no body is received | A fake that an environment variable can switch on |
| D-10 | The budget | A seam in the operation: "may a call be made now?" and "record it", asked before the send. Part 1 has a fake behind it and no table; an absent budget refuses | A spend table before OD-W12-08 and the price are known |
| D-11 | Limits | Longest recording, requests per person, requests at once and the time for the call are required settings with no default. A route with a provider and a missing value does not start | Choosing numbers here |

The contract, in words: `POST /api/v1/me/dictations`, the sound as base64 in a JSON body, and an answer of either the text or "no speech". Refusals: consent needed, not available, too long, not a readable recording, too many requests, could not be turned into text.

## 4. Steps, once the start is open

| Step | What | Tests first; each broken by hand once |
| --- | --- | --- |
| 1 | `platform/speech`: the WAV check, the port, the judgement, the operation | Wrong header, false length, one sample over the limit, extra parts dropped, silence, malformed answer, time-out, abort |
| 2 | The permission (a migration with the next free number), the route, the contract, the audit row, the metrics, the generated clients | Signed out, no permission, no consent, consent withdrawn during the upload, too long, over the rate, no budget: refused, and the port is **not called** |
| 3 | The composition with `none` as the only provider, and the Railway manifest rule | "Not available" in every environment; a second value fails a test; the network guard stays on |
| 4 | The whole route over HTTP with the fake, on PostgreSQL and Redis | Two people at once each get their own text; a marked sentence and marked samples are searched for in every table, stored object, log line, metric, event and error, and are not found |

## 5. What Part 1 does not prove

How well any provider hears a person, how long a real call takes, the languages (OD-W12-09), the accuracy bar (OD-W12-10), and anything about a real voice. No microphone button is built.

## 6. Open points

- **Blocking:** OD-W12-06, then FIX-ID-010.
- **Part 2:** the vendor and its ADR (OD-W12-05), the spend (OD-W12-08), the languages (OD-W12-09).
- **A slow connection.** Uncompressed sound is larger than compressed sound, so D-4 and the longest recording have to be chosen together with the request deadline. Whether the apps can convert on the phones people use is not tested; FIX-TECH-024 measures it. If it fails, D-4 is opened again.
- **Memory.** The bound on requests at once needs a measurement, as label reading had.
- **A new platform package** is proposed under the existing adapter convention. If the reviewer reads it as a material architecture change, it needs an ADR first.

## 7. Acceptance criteria

None is met. This pull request changes one document and does not make the requirement DONE.
