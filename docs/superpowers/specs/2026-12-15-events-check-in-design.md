# Events, check-in, import and voting rooms

**Status:** approved by Jacob on 2026-12-15. Builds on the [registration design](2026-12-15-registration-design.md). Lines marked **(call)** are the author's choices, not something Jacob decided.

## Intent

Today, PNMs at a rush event scan a QR code to a Google Form, upload a picture and pick the event they are at. The picture only helps brothers recognize them. Attendance runs on trust.

Ballot already has everyone's photo from registration. So check-in becomes one scan and one tap, with no photo and no event to pick. Chairs see who came, and on voting night the same people and photos are already in the room.

This completes the spring 2027 pilot.

## Goals

- A registered PNM checks in with one scan and one tap.
- Someone new can sign up during rush, at the door, and be checked in by the same steps.
- Chairs and helpers see names and photos as people arrive.
- PNMs collected in another form can be imported.
- A chair can start a voting room from the cycle's PNMs.

## Non-goals

Proof of attendance, rotating codes, invite-only events, RSVPs, calendar files, member accounts for all brothers, comments, chapter voting, offline use, closing a cycle, and messages to PNMs.

## Anti-goals

- A line forms at the door because of Ballot.
- Helpers, members or a voting room see emails, phone numbers or chairs-only answers.
- An erased PNM's details survive in a copied voting room.
- Standalone rooms or elections behave differently.

## Approaches

| Approach | Trade-off |
| -------- | --------- |
| Code on a screen that changes every 30 seconds | Harder to share, but needs a device at every event. This was the earlier plan (D13). |
| One printed code for the whole rush | Print once, but depends on the schedule being right. |
| **A printed QR code for each event (chosen)** | Print one per event. Someone could share a photo of it, which is fine because attendance runs on trust. |

Jacob chose a different code for each event. A code to type after scanning was also considered. It adds a step and protects nothing, since a typed code is as easy to share.

For voting, PNMs are **copied** into a standalone room, as R11 already says. The room doesn't read the chapter's database.

## Events

A chair adds an event to a cycle: title, place, start, end, and an optional description. Times use the chapter's time zone. Chairs can edit or delete events. Deleting also deletes its attendance, after a confirmation that gives the count.

Each event gets an unguessable token, made the same way as the registration link's. Editing an event never changes its token, so printed codes keep working.

A cycle page gains an **Events** tab. Each event has a page with its attendance and a **Print code** button. The printed sheet shows:

```
┌──────────────────────────┐
│          AKPsi           │
│    Meet the Brothers     │
│   Tue, Jan 26 · 7:00 PM  │
│                          │
│        [QR code]         │
│                          │
│  Scan to check in        │
│  ballot.monck.dev/e/K7…  │
└──────────────────────────┘
```

## Checking in

The code opens `/e/:token`.

**Check-in is open** from 30 minutes before the start until 30 minutes after the end **(call)**, so an event that runs late still works.

| Who scans | What they see |
| --------- | ------------- |
| Registered and signed in on this phone | Their name and photo, and one **Check in** button |
| Already checked in | "You're in", with the time |
| Registered, on another phone | Email, then code, then checked in |
| Not registered | The registration form, then code, then checked in |
| Withdrew earlier | **Rejoin and check in** |
| Before check-in opens | The event's time and place, and a link to register if registration is open |
| After it ends | "This event is over", and the same link |

Someone not signed in first sees two choices: **I've registered** and **I'm new**.

Opening the link never checks anyone in by itself, because link previews and reloads would count **(call)**.

Checking in twice changes nothing. PNMs also see the cycle's events on their own page, with the ones they attended marked. This replaces "Events appear here soon".

### Signing up during rush

While an event's check-in is open, its code also allows new registrations, even after the cycle's deadline or before its opening time. The normal registration link still follows the cycle's dates. Between events, new people can register only if the deadline hasn't passed, so a chair who wants sign-ups all rush sets the deadline to the last day. The date field says so.

- The submission remembers its event. When the emailed code is accepted, the person is registered **and** checked in together, even if check-in closed while they waited for the email.
- If that email was already registered, the existing registration is kept and checked in.
- Asking for another code works for as long as it does for normal submissions: until 10 minutes after check-in closes.
- Editing answers after the deadline stays closed.

### When email fails or is slow

The helper list has a **Waiting for a code** section with the names of people who signed up through this event and haven't confirmed. A helper who can see the person taps **Let them in**. They are registered and checked in, and marked **Email not confirmed**. If the email already has a registration, that one is kept and checked in.

Someone may have mistyped their email, so its real owner must never see their details **(call)**:

- The code already sent to the waiting phone still works until it expires. Entering it confirms the email and signs that phone in.
- Until then, "I've registered" sends no code to that email. The page's usual hint covers it: if no email comes, register again or ask a helper.
- If someone later registers through the form with that email and confirms it, their submission replaces the unconfirmed details. Attendance is kept.

Only submissions made through this event appear there, and only until check-in closes. Each use is logged.

## For helpers and chairs

Helpers are invited with the existing operator script and the `helper` role, and sign in like chairs. After signing in they see events from cycles that aren't closed, nearest first. Chairs reach the same page from the Events tab.

```
Meet the Brothers             42 here
[ Search names              ]
Waiting for a code (1)
  Dana Cole          [Let them in]
Here
  (photo) Marcus Reed      7:04 PM
Not here yet
  (photo) Priya Shah     [Check in]
```

- Helpers see names, preferred names and photos. They never receive emails, answers or the registration list.
- Helpers can check anyone in or undo it, from 30 minutes before the start until a day after the end **(call)**. Chairs can at any time. Undoing is logged.
- People who withdrew are hidden from "Not here yet", but search finds them, marked **Withdrew**. Checking one in asks for confirmation first.
- However a withdrawn person is checked in, they count as registered again, so they aren't left out of voting. Undoing the check-in doesn't withdraw them again; they can do that themselves **(call)**.
- The page updates itself every 5 seconds. Only attendance is fetched that often. The list of names loads once and then every minute, or when attendance names someone unknown. This keeps database reads low.

Chairs also get each person's event count in the registration list, the events they attended in their details, and one Yes/No column per event in the export.

## Importing PNMs

For people collected in another form. A chair uploads or pastes a CSV, then says what each column is, as in today's room import: **name**, **email**, **photo**, one of the form's questions, or ignore. Ballot guesses first. Name and email are required. A column with no matching question is ignored, and the page suggests adding the question to the form first.

Before saving, a preview gives the counts: new, already registered, repeated in the file, and unusable, with the row and reason for each unusable one.

- **Matching** is by email. An existing registration is never changed, except to add a photo it lacks. If an email appears twice in the file, the last row wins, since people resubmit forms.
- **Answers** keep the question's audience. Text that isn't one of a choice question's options is kept as written.
- **Photos** from Google Drive links are copied one at a time after the import, with progress and the same messages as today's room import. Only Drive addresses are fetched. Importing the same file again retries missing photos.
- Imported people are marked **Imported** until they confirm their email. Ballot doesn't email them.
- Imported people can use "I've registered" at an event, which confirms their email.
- If an unconfirmed imported person later registers through the form, their own submission replaces the imported details, and they keep their attendance.
- The limit is 500 rows per import. Saving is all or nothing. It is logged with the count only.

## Starting a voting room

From the cycle, a chair chooses **Start a voting room**. They see everyone who hasn't withdrawn, with a filter for "came to at least N events" and a checkbox each. Ballot creates an ordinary standalone room and opens its host screen in that browser.

- **Copied:** name, with the preferred name in brackets if there is one, photo, and answers to questions marked for brothers.
- **Never copied:** email, attendance, and chairs-only answers. A question's audience comes from the newest form version that contains it, so making a question chairs-only also covers older registrations. An answer given while its question was chairs-only stays out too.
- **Photos** are copied after the room opens, a few per request, with progress. The room needs its own copies because it deletes its photos when it expires.
- The copy is a snapshot. Later edits don't reach the room. To refresh, start another room.
- The host key is stored only in that browser, as it is today. The page says to run the vote from that device.

The cycle keeps a list of rooms made from it, with their codes and dates.

### Erasing someone who was copied

Erasing a PNM, by a chair or by the daily job, also removes them from every room they were copied to:

- **Before voting starts,** they leave the room's list.
- **Once voting has started,** their name becomes "Removed person", and their photo and answers are deleted. Their place and votes stay, so nobody's ranking or Yes count changes mid-vote.

Screens already open update at once. The room step comes first. If it fails, the erase fails with a message and can be tried again, so nobody is told they were erased when they weren't. A room that has expired, or whose list was replaced, counts as done. CSV files a host downloaded are outside Ballot's reach, and the confirmation says so.

## Data

A new D1 migration, `0003`. Existing migrations aren't edited.

| Change | Columns | Notes |
| ------ | ------- | ----- |
| `event` | `id`, `chapter_id`, `cycle_id`, `token`, `title`, `description`, `place`, `starts_at`, `ends_at`, `created_at` | Token unique. `UNIQUE (chapter_id, cycle_id, id)` |
| `attendance` | `chapter_id`, `cycle_id`, `event_id`, `pnm_id`, `method` (code, helper), `recorded_by`, `at` | Key `(event_id, pnm_id)`. Deleted with its event or PNM |
| `pnm.unconfirmed` | 0 or 1, default 0 | Set for people imported or let in. Cleared when their email is confirmed |
| `pending_registration.event_id` | Nullable | Cleared if the event is deleted |
| `room_copy` | `room_code`, `chapter_id`, `cycle_id`, `created_by`, `created_at`, `loaded_at` | `loaded_at` is set once the room is filled |
| `room_copy_pnm` | `room_code`, `pnm_id`, `room_pnm_id` | Deleted once the room has removed the PNM, who can't be erased before that |

Keys include the chapter and cycle, so a PNM can't be checked in to another cycle's event. The daily job deletes `room_copy` rows whose room no longer exists.

The room's own tables don't change. `VotingRoom` gains methods that only the Worker can call, to load copied PNMs, attach a copied photo and erase one PNM. No new WebSocket messages are added.

## Constraints

- The PNM cookie is only sent to `/api/pnm/:cycle`. The check-in action therefore lives under that path, and the public event lookup returns the cycle's id.
- `test/room.test.ts` and `test/elections.test.ts` pass unedited.
- New chapter routes are added to the table in `test/chapters.test.ts`. Event attendance routes and chapter photos accept chairs and helpers. Everything else stays chair-only.
- Nothing is hardcoded to AKPsi.
- Workers' free plan limits database queries and outside requests per call, so imports write in few statements and photos are copied in small groups.

## Email limit

Every new sign-up sends at least one email, and the daily cap is 90 because Resend's free plan allows 100 a day. A first event with more than 90 new people would reach it. Chairs already see a warning. At the cap, the sign-up is still saved and the person appears under "Waiting for a code", so helpers can let them in **(call)**. This applies only to sign-ups through an event. A paid Resend plan avoids the problem.

## When things go wrong

| Problem | What happens |
| ------- | ------------ |
| The email doesn't arrive or can't be sent | The person is told to ask a helper, who lets them in |
| The phone has no signal or battery | A helper checks them in from the list |
| Someone checks in from home | A helper or chair undoes it |
| The event was deleted | "This code doesn't work any more. Ask someone at the event." |
| A photo fails to copy to the room | The room works without it, and the chair can retry |

## Testing

- Check-in: each row of the table above, both edges of the open window, two scans at once, and another cycle's event.
- Late sign-up: allowed only through an open event, and checked in when the code is accepted, including after check-in closes.
- Letting someone in: works with email down or at the cap, keeps an existing registration, and leaves the email unconfirmed. The email's real owner never sees that person's details. The waiting phone's code still works afterwards.
- Roles: every new route in the tenant table. No response to a helper contains an email or an answer.
- Import: repeated emails, importing twice, existing registrations unchanged, imported people later registering.
- Rooms: no chairs-only answer or email reaches the room, including for questions changed to chairs-only later. Erasing works before and during voting, and after the room expires.
- By hand: printed codes on a real iPhone and Android phone, and a rehearsal with about 30 people.

## Build order

1. Events and the printed code.
2. Check-in for registered PNMs, and the helper list.
3. Sign-up at an event, and letting people in.
4. Attendance in the registration list, details and export.
5. CSV import.
6. Voting rooms and erasure.

Each step works without the ones after it. Alongside, update the planning docs that still describe the rotating code, and record the change to D13.

## Left to the builder

File layout, exact API shapes, components, wording, print styles and visual details within Ballot's current style.
