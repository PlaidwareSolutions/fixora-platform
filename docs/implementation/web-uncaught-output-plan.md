# The error output of the web applications' servers - Plan and Implementation Record

**Scope:** the server process (`next start`) of `homeowner-web`, `technician-web`, `contractor-web`,
`operations-web` and `management-web`. **Owner:** platform. **Review tier: HIGH** (logs and personal data).
**Branch:** `req/web-uncaught-output`, on top of `req/uncaught-error-output`. No route, migration or setting.

## 1. The rule

What a web application's server writes about an error is **one or two lines in the log format, built from closed
lists**: no message, stack text, cause, name or property of the error, no address and no header of the request. This
holds for an uncaught exception, for a rejected promise nobody handled, and for an error while a page, a route or the
request hook (`proxy.ts`) answers. The process goes on.

## 2. What Next.js 16.3.6 offers (read in its own documentation and code)

- `instrumentation.ts`: `register()` runs once before the server answers; `onRequestError` is told of every error the
  server catches. Both are stable. `onRequestError` is **in addition** to Next's own output, not instead of it.
- Next prints each of these errors itself with `console.error`, and there is no setting against it: `logging` is about
  requests, and `quiet` cannot be given to `next start`.
- Next listens for `uncaughtException` and `unhandledRejection`, prints, and goes on.

## 3. Decisions

| ID | Topic | Built | Why |
| --- | --- | --- | --- |
| W-1 | Place | `installWebServerErrorOutput` of `@fixora/platform-observability/web-server-errors`, called by `register()` of each application's `src/instrumentation.ts`. Production builds on Node only: `next dev` and `next build` print as before | The one place Next gives us before the first request. Web applications may import platform packages (they already use `platform-config`); the entry point imports Node only, so nothing else of the package comes with it |
| W-2 | One way out | `console.error` and `console.warn` of the server process write the safe line instead of their arguments, texts included | Next prints an error in many places, and a thrown text arrives there as a plain text: a rule by type would let it through. Nothing in the five applications writes to the console on the server |
| W-3 | Which error | Own listeners, placed before Next's, name an uncaught exception or rejection; the line Next then causes for the same error object is left out | Otherwise two lines for one error. A text is no object and cannot be remembered: a rejected text gives two lines, a thrown one three (our listener, Next's, and Next's second print) |
| W-4 | Where | `onRequestError` adds a second line with the route's file path (only one listed in the build's own manifest) and the kind of answer. Path, headers and digest are not used. Next does not call it for an error of the request hook (seen in the real process), so that one has the first line only | The address can hold an ID or a code; the digest is a short hash of the text and can be set by an error. Next prints before it calls `onRequestError`, so the two lines cannot become one without holding the first back |
| W-5 | Wrong settings | A `ConfigError` line names the findings' codes and keys, never a value, and only in the form of a code and a key | It is how the owner learns which setting is missing; the message cannot be repeated |
| W-6 | Positions | None | The built server files are bundled and minified, and their lines say nothing without the same build |
| W-7 | The process goes on | Neither an exception nor a rejection ends it | See section 4 |
| W-8 | Shared code | The lists, the class and code rules and the writing move from `uncaught.ts` to `error-line.ts`, used by both. The backend's output is unchanged | One rule, one place |
| W-9 | The edge check of the staff applications | `staff_edge_access_misconfigured` names the error's class and, for a `ConfigError`, the findings' codes and keys, with the same code. The answer to the request is as before | The same rule for every line about an error; this one goes to standard error, which W-2 does not cover |

## 4. Why the process does not end, unlike the API and the workers

- A backend process ends because it could commit a wrong result from memory it cannot trust. A web server owns no
  record: every change goes through the API, which checks it again.
- Next waits for some promises late on purpose, so a rejection nobody handled **yet** is normal there and harmless.
- One failed request would interrupt the page for everybody else.
- This is today's behaviour and Next's own. Only the output changes.

The host does nothing then: the service stays up and `/health` stays 200. If a start fails, Next ends the process with code 1.

## 5. Tests

- `platform/observability/src/web-server-errors.test.ts`: a process of its own with Next's two listeners beside ours.
- `tests/e2e/src/specs/web-server-errors.spec.ts`: **the five real applications**, built, under `next start`, each with
  a planted exception, rejection, thrown text, rejected text and failing page; everything printed and the answer's body
  are searched for the sentence, `/health` and the page answer 200 afterwards. It runs with the browser suites, because
  they have the five builds, and it is what notices a new version of Next.js that prints elsewhere.

## 6. Limits

- Before `register()` runs, Next prints as it always does: a wrong `next.config.ts`, a port in use, a missing build. No
  request has been answered then.
- A text that Next itself prints with `console.error` or `console.warn` while it runs is withheld too (W-2). To read it,
  repeat the case with `next dev`.
- `console.log` and `console.info` are not changed. Nothing on the server uses them.
- **An error's own `digest` goes to the browser:** Next sends it in the page as it is. None of our errors has one.
- `/health` is asked at a deployment, not while the service runs.
