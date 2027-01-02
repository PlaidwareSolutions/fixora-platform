# The last output of a backend process - Plan and Implementation Record

**Scope:** `fixora-api`, `fixora-worker`, `fixora-ai-worker`. **Owner:** platform. **Review tier: HIGH** (logs and
personal data). **Branch:** `req/uncaught-error-output`. No route, migration, setting or dependency.

## 1. The rule

An error that nobody caught writes **one line in the log format and ends the process with code 1**. The line holds
values from closed lists only. Nothing of the error's message, stack text, cause, name or properties is repeated. The
same line is written when a start or a stop fails with an error that is not a list of configuration findings. When a
start fails after the logger stands, the logger's own line (`<service> failed to start`) comes before it; it holds the
fixed code and the fixed text of our own error definition, and nothing of the cause.

## 2. Decisions

| ID | Topic | Built | Why |
| --- | --- | --- | --- |
| U-1 | Place | `installUncaughtHandler`, an entry point of its own: `@fixora/platform-observability/uncaught`. It imports Node only | It has to stand before the modules whose loading can fail, the logger and the configuration included. Each `main.ts` imports `./uncaught.js` first |
| U-2 | Identity | The service name is a constant of the entry point; `SERVICE_VERSION` and `APP_ENV` are read directly and written only when they have the form of a version and the name of an environment, otherwise `unknown` | There may be no loaded configuration yet |
| U-3 | The fields | `error_class` from a list (otherwise `Error` or `NotAnError`); `error_code` from a list of our own fixed codes; `cause_code` from a list of system, Node, TLS and PostgreSQL connection codes, each only then; `positions` | Each value written is the list's own entry, not the error's |
| U-4 | How an engineer finds the cause | `positions`: up to three places in our own code, nearest first, as `<file>:<line>` of the built file. With the version in the same line this names one line of one commit. The source map beside the file leads to the TypeScript | A stack is text that starts with the message, so it is not believed: a place is written only when it has the form of our own paths, the file exists and it has that many lines. A message that imitates a frame can name a wrong place, and can say nothing else. Only the last 20,000 characters and lines of at most 500 are looked at, so a long text cannot hold the end |
| U-5 | End at once, no orderly stop | The line is written, the reporter is told, `process.exit(1)` | The reason for ending is that memory can no longer be trusted. The orderly stop does not hand work back: it lets running requests and jobs **finish**, so it would run application code on that state and commit its results. Everything else is already built for a process that disappears: an open transaction is rolled back by PostgreSQL, an unpublished event stays in the outbox, a scheduled job's lease runs out, and BullMQ gives an unfinished job to another worker once its lock ends (`lockDuration`, twice the job's time limit). Consumers are idempotent |
| U-6 | The price of U-5 | Requests in flight lose their connection (clients repeat with their idempotency key). A job waits for its lock to run out before it runs again: twice the job's time limit. **Steps of the API that follow a commit are lost:** asking the payment provider, and reading a payee's status again, are made up for by the worker's repeating jobs (`RECONCILE_PAYMENTS_SETTINGS`, `RECONCILE_PROVIDER_FACTS_SETTINGS`); a staff **manual action stays `EXECUTING` until a person resolves it** | The same as when the platform stops a container hard, or memory runs out |
| U-7 | The line is not lost | It is written with a synchronous call, standard output first, standard error if that fails, at most half a second against a reader that does not read | `process.exit` drops what a stream still holds |
| U-8 | A second error | While ending, the next one ends the process without a word. `exit` listeners are removed first, because one that throws would make Node print that error, and one that loops would hold the process | Nothing may hold or widen the last output |
| U-9 | The error reporter | It is told `process.uncaught` with an **empty** error | The reporter is where a vendor will be connected one day |

## 3. What exists for a repeated error

The host starts a process that ended with a code other than 0 again, a limited number of times. A job that was in hand is
delivered again, and set aside for a person when it ends the process repeatedly: `queue-stall-limit-plan.md`.

## 4. Tests

- `platform/observability/src/uncaught.test.ts`: processes of their own, everything they print searched for a planted
  sentence: in the message, cause, a property, the name, the class name, the code, an `AggregateError`, a rejected
  text, imitated frames, a very long line, an error that throws when it is read, a second error while ending, an `exit` listener that
  never returns.
- `apps/api/src/uncaught-error.integration.test.ts`: the three real processes from their built entry points, while
  they load, while they start and while they run.

## 5. Limits

- A module that cannot be found or parsed fails before any of our code runs. Node then prints our own file path and
  source line, and no data.
- Out of memory and a crash inside Node or a native module end the process without any listener.
- A reporter that sends over a network needs time that the process does not give it. Today's reporter writes to the
  log at level `debug`.
- An error that comes from a library with no frame of ours has an empty `positions`; the class and the code remain.
- The line has no request id.
- Not part of this: the command-line tools. The web applications: `web-uncaught-output-plan.md`.
