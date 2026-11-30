# @fixora/staff-shell

The shared client shell of the two staff web applications, `operations-web` and `management-web`
(FIX-SEC-005 Part 2b; OD-W8-28 A): the access gate and its screens, the second-factor screens, the
sign-in form, the sign-out button, the draft store, the notices, the redacting reporter, the
session-limit and person guards, the security headers, the access rules and the client services.

## How an application uses it

Each application passes a `StaffShellProfile` (its brand, home path, form id prefix, the sentences of
its access copy that name it, its admission reads, its shell frame and its sign-in notice) and its own
composition of the sign-in provider to `buildStaffServices`, and wraps its pages in
`StaffServicesProvider` and `AccessGate`. Each application keeps what is its own: its settings and
configuration, its sign-in provider composition (the one module that names the identity vendor), its
entry permission and navigation, its admission reads, its shell frame and its screens.

The entry permission, and the permission of each navigation entry, is one key or a list of keys of
which any one is enough (`EntryPermission`; an empty list admits nobody). Management passes one key;
Operations passes its two surface keys (founder round 32). `holdsAny` is the same test for an
application's own page gates. All of it is presentation: the server authorises every call.

## Boundaries

- Browser-safe: `@fixora/tsconfig/library.json` with the DOM library; no Node built-in, no server
  package, no `process.env` (`src/source-scan.test.ts`).
- Names no vendor and imports no vendor adapter: the sign-in port and session controller of
  `@fixora/auth-client` only.
- Holds no configuration and no value of a founder, legal or commercial kind.
- Tests render to static markup in Node (no DOM library), as the applications' suites.
