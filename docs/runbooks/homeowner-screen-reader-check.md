# Homeowner screen-reader check on real phones

**Owner:** homeowner application (FIX-HO-020, gap G-HO-020-1). **Plan:** `docs/implementation/FIX-HO-020-plan.md`. **Why:** the automated checks prove that names, headings and messages exist. Only a person with a real phone can tell whether the app makes sense when it is heard instead of seen.

> **Status: not run.** The plan gives this check to the owner. A part-owner agreed on 2026-12-24 to run it, on an iPhone and an Android phone. It waits for a synthetic Homeowner account on Staging.

You need an iPhone with Safari, an Android phone with Chrome, and a synthetic Homeowner account on Staging. Use made-up details only: never a real name, address or photo of a person. Do not copy a code, a password or a link from an email into this file.

## Switch the reader on

| | iPhone: VoiceOver | Android: TalkBack |
| --- | --- | --- |
| On and off | Settings, Accessibility, VoiceOver. Or tell Siri "Turn on VoiceOver" | Settings, Accessibility, TalkBack. Or hold both volume keys for three seconds, where that shortcut is on |
| Next or previous item | swipe right or left with one finger | the same |
| Press the item | double-tap anywhere | the same |
| Scroll | swipe with three fingers | swipe with two fingers |
| Jump by heading | turn two fingers like a dial to "Headings", then swipe down | swipe up or down until "Headings" is chosen, then swipe down (older versions differ) |

Learn how to switch it off before you start: while it is on, a single tap only selects.

## What to check on every screen

Try each screen **without looking at it** first, then look.

| # | Question | Fails when |
| --- | --- | --- |
| 1 | After the page opens, can you tell which page it is? | silence, or only the site's name |
| 2 | Does every button, link and field say what it is for? | "button" alone, a file name, or a code |
| 3 | Is the order sensible? | it jumps around, or reads something that is hidden |
| 4 | Do the headings take you to the main parts? | none, or one that misleads |
| 5 | Can you do the screen's main job by ear alone? | you have to look |
| 6 | When something changes or fails, are you told without searching? | silence after pressing |
| 7 | Is every button easy to hit with a thumb? | you hit its neighbour |

Then, with the reader **off**, set the browser's text to 200 % (Safari: the page menu beside the address; Chrome: Settings, Accessibility): nothing may be cut off or overlap.

## The screens

Fill in one row per screen. Write **Pass**, **Fail** or **Not reached**. Never write Pass for a screen you did not open.

### Part A: can be done with one Homeowner account

| Screen | Do this | iPhone | Android | What went wrong |
| --- | --- | --- | --- | --- |
| `/sign-up` | read it all; do not create a second account | | | |
| `/sign-in` | sign in; also try a wrong code once | | | |
| `/forgot-password`, `/reset-password` | ask for a reset | | | |
| `/onboarding/terms`, `/onboarding/household` | a new account sees these once | | | |
| `/home` | find what to do next | | | |
| `/property`, `/property/onboard` and its equipment and done pages | add a made-up home and one item | | | |
| `/property/equipment` and one item | find the item | | | |
| `/history`, `/maintenance` | add one maintenance entry; submit it empty once | | | |
| `/diagnose`, `/diagnose/intake` | describe a made-up problem | | | |
| `/diagnose/capture` | allow the camera; record something neutral | | | |
| `/diagnose/status` | wait on it and listen for the change | | | |
| `/notifications`, `/account/preferences` | switch one notice off and on | | | |
| `/account/privacy`, `/account/passkeys` | read only; delete nothing | | | |
| `/households/[householdId]`, `/waitlist`, `/support` | read | | | |

### Part B: needs a job in progress, so do it during the Wave 5 Staging session

| Screen | Do this | iPhone | Android | What went wrong |
| --- | --- | --- | --- | --- |
| `/diagnose/result`, `/diagnose/book` | find the result; choose a time | | | |
| `/diagnose/request` | listen as the technician sets off and arrives | | | |
| `/service/[requestId]/scope` | read the scope | | | |
| `/service/[requestId]/scope-change` | hear both prices and the difference; approve | | | |
| `/service/[requestId]/complete` | read the finished work | | | |
| `/service/[requestId]/payment` | read only; no payment on Staging | | | |

`/account/pending`, `/account/restricted` and `/auth/callback` appear only in special states: record them if you meet them.

## Record

| | iPhone | Android |
| --- | --- | --- |
| Phone and system version | | |
| Browser version | | |
| Who and when (UTC) | | |
| Staging commit | | |

FIX-HO-020 can be completed when both parts are recorded on both phones and every Fail is fixed or accepted by the owner in writing. A fix is its own change; this file only records.
