# Homeowner screen-reader check on real phones

**Owner:** homeowner application (FIX-HO-020, gap G-HO-020-1). **Plan:** `docs/implementation/FIX-HO-020-plan.md`.

> **Status: not run.** The plan gives this check to the owner. A part-owner agreed on 2026-12-24 to run it, on an iPhone and an Android phone. It waits for a synthetic Homeowner account on Staging. Nothing below has been tried on a real phone yet: where a phone's own menu is named, it may be worded a little differently on yours.

## What this is, in plain words

A person who cannot see the screen uses a phone by listening: the phone reads each item aloud. You do the same for one session and write down where Fixora is confusing. The automatic checks already prove that every button has a name and every error has a message. They cannot tell whether the app **makes sense when you only hear it**. You need no technical knowledge.

**Time:** allow about two hours for each phone for part A. You can stop after any step and go on another day. **Part B** needs a technician and staff, so it is done during the Wave 5 Staging session, not alone.

## Before you start

Tick each one:

- [ ] An iPhone (use Safari) or an Android phone (use Chrome). Both are needed in the end; start with either.
- [ ] A test Homeowner account on Staging and access to its mailbox, because the sign-in code arrives there. Ask the lead engineer. Never use your own account.
- [ ] A quiet room or headphones, a charged phone, and Wi-Fi.
- [ ] A second device or paper for your notes.
- [ ] The first page open on the phone, reader still off: `https://fixora-staging-homeowner.nawazcoded.me`

**Rules.** Use made-up details only: never a real name, address or photo of a person. Do not write a code, a password or a link from an email into this file. If a test uses the camera, film a wall or a table.

## Step 1: learn the reader (10 minutes, once per phone)

**First learn how to switch it off**, because while it is on, one tap only selects.

| To do | iPhone (the reader is called VoiceOver) | Android (the reader is called TalkBack) |
| --- | --- | --- |
| Switch it on and off by voice | say "Hey Siri, turn on VoiceOver" or "turn off VoiceOver" | say "Hey Google, turn on TalkBack" or "turn off TalkBack" |
| Switch it on and off by hand | Settings, Accessibility, VoiceOver | Settings, Accessibility, TalkBack |
| Go to the next item | swipe right with one finger | swipe right with one finger |
| Go to the item before | swipe left with one finger | swipe left with one finger |
| Press the item you just heard | double-tap anywhere on the screen | double-tap anywhere on the screen |
| Scroll | swipe up with three fingers | swipe up with two fingers |
| Jump from heading to heading | turn two fingers on the screen like a dial until you hear "Headings"; then swipe down with one finger | swipe up or down with three fingers until you hear "Headings"; then swipe down with one finger |
| Type | go to the field, double-tap, then find each letter and double-tap it. You may switch the reader off to type, and on again | the same |

Practise on the first page: swipe right until you hear "Sign in", go one back, go one forward. When that feels easy, go on.

## Step 2: how to check one screen

Do this on every screen of the lists below.

1. Open the screen as the list says. **Look away from the phone.**
2. Listen to the first words. Then swipe right through the whole screen, item by item.
3. Do the task in the list, still without looking.
4. Now look, and answer the seven questions.

| # | Question | Write Fail when |
| --- | --- | --- |
| 1 | Could you tell which screen it is? | you heard nothing, or only "Fixora" |
| 2 | Did every button, link and field say what it is for? | you heard only "button" or "link", or a row of letters and numbers |
| 3 | Was the order sensible? | it jumped around, or read something you cannot see on the screen |
| 4 | Did the headings take you to the main parts? | there were none, or one was misleading |
| 5 | Could you do the task by ear alone? | you had to look |
| 6 | When something changed or failed, were you told at once? | silence after you pressed, or the same message twice |
| 7 | Was every button easy to hit with a thumb? (reader off) | you hit the one beside it |

**Write one word per screen:** **Pass** when all seven are fine, **Fail** when any is not, **Not reached** when you could not open it. Never write Pass for a screen you did not open. For a Fail, write the number of the question and what you heard, for example: "2: heard only 'button' after the photo".

## Step 3: part A, alone, with one test account

Go down the list in order; each screen leads to the next. The words in quotation marks are what the screen really says. The address in the second column is only for the engineer who fixes something.

### A1. Before you sign in

You must be signed out for rows 1 to 6. If the phone is still signed in, sign out first: "Account", then "Sign out".

In rows 3 to 6 you press a button with an empty field. **Did you hear the message once?** Silence is a Fail, and hearing it twice is one too (question 6).

| # | Screen | Do this | iPhone | Android | What went wrong |
| --- | --- | --- | --- | --- | --- |
| 1 | First page `/` | listen to all of it, then find "Sign in" | | | |
| 2 | Support `/support` | open "Support"; find out how to reach someone; go back | | | |
| 3 | Create an account `/sign-up` | from the sign-in page open "Create an account with a password", if it is offered. Press "Email me a code" with the field empty: you should hear "Enter your email address." Do **not** create a second account | | | |
| 4 | Forgotten password `/forgot-password` | from the sign-in page open "Forgot your password?", if it is offered. Press the button with the field empty once, then ask for a reset for the test account | | | |
| 5 | New password `/reset-password` | open the link in that email; press the button with the field empty once; then choose a new password for the test account | | | |
| 6 | Sign in `/sign-in` | the new password signed you in, so sign out first: "Account", then "Sign out". Press the button with the field empty once; type a wrong code once and listen for what is said; then sign in | | | |
| 7 | Terms `/onboarding/terms` | only a new account sees this: listen to the terms and accept them. Otherwise write Not reached | | | |
| 8 | Household `/onboarding/household` | only a new account sees this: create the household. Otherwise write Not reached | | | |

### A2. The home

| # | Screen | Do this | iPhone | Android | What went wrong |
| --- | --- | --- | --- | --- | --- |
| 9 | Home `/home` | find what you could do next | | | |
| 10 | How Fixora works `/welcome` | open "Account", then "How Fixora works"; go through the four steps; after each step you should hear the new step's title | | | |
| 11 | Your homes `/property` | open "Account", then "My homes" | | | |
| 12 | Add a home `/property/onboard` | from "Account" choose "Add another home" (or "Add your home"); send it empty once and listen; then enter a made-up address | | | |
| 13 | Its equipment `/property/onboard/equipment` | add one item | | | |
| 14 | Home added `/property/onboard/done` | listen; you should hear that it worked | | | |
| 15 | Change the address `/property/address` | from the home choose "Change the address"; change the house number and save | | | |
| 16 | Equipment list `/property/equipment` | from the home choose "Equipment list"; find your item | | | |
| 17 | One item `/property/equipment/[equipmentId]` | open the item; listen to its details | | | |
| 18 | Its numbers `/property/equipment/[equipmentId]/edit` | choose "Correct model and serial number"; enter made-up numbers and save | | | |
| 19 | Maintenance `/maintenance` | from "Account" choose "Maintenance"; send the form empty once; then add one entry | | | |

### A3. A problem at home

| # | Screen | Do this | iPhone | Android | What went wrong |
| --- | --- | --- | --- | --- | --- |
| 20 | Start `/diagnose` | press "Diagnose"; choose the home | | | |
| 21 | The questions `/diagnose/intake` | describe a made-up, harmless problem, such as a dripping tap | | | |
| 22 | Photos and video `/diagnose/capture` | allow the camera; film a wall; send | | | |
| 23 | Progress `/diagnose/status` | stay on it with the reader on; you should hear when something changes | | | |
| 24 | Open services `/services` | press "Services"; find the problem you just sent | | | |
| 25 | Calendar `/calendar` | from "Account" choose "Calendar"; go to another day; find out whether a visit is planned | | | |
| 26 | History `/history` | press "History" | | | |

### A4. The account

| # | Screen | Do this | iPhone | Android | What went wrong |
| --- | --- | --- | --- | --- | --- |
| 27 | Account `/account` | listen to all rows; change the look (light or dark) and change it back | | | |
| 28 | Notifications `/notifications` | open the bell at the top | | | |
| 29 | Notification choices `/account/preferences` | switch one notice off and on again | | | |
| 30 | Passkeys `/account/passkeys` | listen only; remove nothing | | | |
| 31 | Privacy `/account/privacy` | listen only; **do not** close or delete the account | | | |
| 32 | Household `/households/[householdId]` | from "Account" choose "Household" | | | |
| 33 | Waitlist `/waitlist` | type `/waitlist` after the address of the site; listen only | | | |

## Step 4: large text, reader off

Set the text to 200 %. On the iPhone in Safari: the page menu beside the address, then the larger letter until it says 200 %. On Android in Chrome: the three dots, Settings, Accessibility, then the text size to 200 %. Row 6 is the sign-in page: sign out first ("Account", then "Sign out"), look at it, and sign in again for the others. Then open these screens and check that no words are cut off and nothing lies on top of something else. Set it back afterwards.

| Screens | iPhone | Android | What went wrong |
| --- | --- | --- | --- |
| rows 6, 9, 11, 12 | | | |
| rows 21, 24, 25, 27 | | | |

While you are here, **press and hold** a few buttons outdoors or in bright light: the words on them must stay readable.

## Step 5: part B, during the Wave 5 Staging session

These screens exist only while a technician is working on a request. Check them as in step 2.

| # | Screen | Do this | iPhone | Android | What went wrong |
| --- | --- | --- | --- | --- | --- |
| 34 | The result `/diagnose/result` | open it from the progress screen; the safety advice should come first | | | |
| 35 | Choose times `/diagnose/book` | choose a time and send the request | | | |
| 36 | Your request `/diagnose/request` | stay on it while the technician sets off and arrives; you should hear each change | | | |
| 37 | The work agreed `/service/[requestId]/scope` | listen to what will be done | | | |
| 38 | A change `/service/[requestId]/scope-change` | hear both prices and the difference; approve it | | | |
| 39 | Finished work `/service/[requestId]/complete` | listen to what was done; sign it off | | | |
| 40 | Payment `/service/[requestId]/payment` | listen only; there is no payment on Staging | | | |

**Only if you meet them.** Three screens appear in special situations: `/account/pending` (the email is not confirmed yet), `/account/restricted` (the account was blocked) and `/auth/callback` (coming back from another sign-in). Write them down here if you see one:

| Screen | iPhone | Android | What went wrong |
| --- | --- | --- | --- |
| | | | |

## Step 6: fill in the record

| | iPhone | Android |
| --- | --- | --- |
| Phone and system version (Settings, General, About; or Settings, About phone) | | |
| Browser version | | |
| Who (role, not a name: this file is public) and when | | |
| Staging version (the engineer fills this in) | | |

Give the filled tables to the engineer, as a photo or as text. You are done.

**For the engineer.** FIX-HO-020 can be completed when both parts are recorded on both phones and every Fail is fixed or accepted by the owner in writing. A fix is its own change; this file only records. `apps/homeowner/src/app/screen-reader-runbook.test.ts` fails when the app gets a page that this file does not name, or this file names a page the app no longer has.
