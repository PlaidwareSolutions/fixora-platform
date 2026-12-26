# @fixora/design-system

Design tokens and design-language primitives shared by all Fixora clients.

## Status

Skeleton created by FIX-REPO-003. This package proves structure and build mechanics only: it
compiles, typechecks and lints, and its public entry point is intentionally empty. Its
substantive API is owned by the client application requirements, guided by the Client & Experience Architecture Standard section 24 (typography, spacing, radius, elevation, semantic colours, status states). Do not add contracts here ahead of that requirement.

## The glass theme

`theme.css` is the shared look of the five clients (Client Standard section 24), carried over from the
founder's mobile design: colours for light and dark, the Manrope font (SIL Open Font License 1.1,
`fonts/OFL.txt`), buttons, cards, fields, menus and the phone's bottom bar. Each client imports
`@fixora/design-system/theme.css` after its own `globals.css`. It restyles existing markup only: no
wording, route, permission or request depends on it. The bottom bar is the same Main navigation,
placed by the `dock` class, so every link exists once.

Dark follows the device. An app that lets the person choose sets `data-theme="light"` or `"dark"` on the
`html` element; without it nothing changes.

## The workspace layout

`workspace.css`, imported after `theme.css`, is the frame of the signed-in screens and the blocks they are
composed of. `.workspace` around the header and `main` gives a side menu from 64rem and a menu strip (or
the bottom bar, with `.has-dock`) below it. `data-icon` on a menu entry or an `.icon-chip` names its
picture. Blocks: `.page-head`, `.lead`, `.actions`, `.section-title`, `.grid`, `.split`, `.stat`, `.tile`,
`.rows`, `.chip` (`data-tone` good, wait or stop: the word always says it too), `.empty`, `.fields`,
`.help`, `.table-wrap` and `details.more`. An app adds its own CSS only for what these cannot say.

## Boundaries

- Browser-safe by default: compiled with `@fixora/tsconfig/library.json`, which excludes Node.js
  globals. Switch to `node.json` only if the owning requirement makes this a server-only package.
- Consumed only through its public entry point (`@fixora/design-system`); deep imports into `src/` or
  `dist/` are rejected by `@fixora/eslint-config`.
- No vendor SDK imports. Provider integrations live behind adapters under `platform/`
  (Architecture Constitution section 14).
- Dependencies on other Fixora packages use `workspace:*`; external dependencies use the pnpm
  catalog in `pnpm-workspace.yaml`.
- Add a `test` script and tests beside the source as soon as the package gains behaviour; the
  workspace validator requires a `test` script wherever test files exist.
