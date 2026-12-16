# Foundations and PNM registration

**Status:** awaiting Jacob's approval. Background is in `docs/recruitment/`.

## Intent

AKPsi should be able to open Spring 2027 sign-ups in Ballot: a PNM scans a QR code, fills in a short form on their phone and confirms their email, and chairs see who registered. This is the first feature that needs accounts and a database, so it also sets those up.

## Goals

- A PNM registers in about three minutes, with no account.
- Chairs can edit the form, share it, read registrations and export them.
- The chapter, sign-in and database work here supports every later phase.
- Standalone rooms behave exactly as they do now.

## Non-goals

Each of these gets its own later design: events and check-in, CSV import, copying PNMs into a room, comments, interactions, chapter voting, bids, passkeys, and a screen for inviting members.

## Anti-goals

- A stranger can register someone else's email, or learn whether an email is registered.
- Members or the public can see phone numbers, accommodation needs or email addresses.
- A slow or failed email leaves a PNM stuck with no explanation.

## Approaches

1. **D1 and Better Auth inside the current Worker (recommended).** Matches the approved architecture. Better Auth needs a deployed test first.
2. **The same, with our own sign-in code.** Fewer unknowns, but more security-critical code to own. This is the fallback if the test fails.
3. **Keep Google Forms and improve the import.** Ready today, but teaches nothing about the new system and leaves check-in without verified PNMs. This is the fallback if rush starts first.

## Build order

1. Database, staging and the deployed sign-in test. **Stop here if sign-in is unreliable**, and switch to approach 2.
2. Chair accounts.
3. Cycle and form.
4. Public registration.
5. Registration list, export and erasure.

## Foundations

- **D1:** one database per environment, with SQL migrations in `migrations/`. The deploy workflow applies them before deploying the Worker.
- **Staging:** a second Wrangler environment with its own D1, R2 bucket, rooms and secrets. It holds made-up people only.
- **Routing:** new routes use Hono, and request bodies are checked with Zod. Existing room routes in `src/worker/index.ts` are left alone.
- **Email:** one `sendEmail` function backed by Resend. Local runs print the message to the terminal instead of sending it. Staging sends only to an allowlist.
- **Secrets:** Better Auth secret, code-signing secret, Resend key and Turnstile secret.

**Sign-in test passes when** email codes work on a real iPhone and Android phone, 200 requests spread over cold starts and cancelled connections all finish, and CPU time fits the plan in use. The free plan allows 10 ms per request. If sign-in needs more, Workers Paid becomes necessary at this step.

## Chair accounts

- An operator script creates the chapter, with its name, web name and time zone, and issues invitations with roles.
- The invitation link opens `/invite` with its secret in the fragment. The person confirms the invited email with a code and their account is created.
- `/sign-in` takes an email, then a six-digit code. It gives the same answer for unknown emails.
- Sign-ins last 30 days and can be ended from the account menu.
- Roles used here are `admin` and `chair`. Someone who does both holds both.

## Cycle and form

A chair creates a cycle with a name, opening time and deadline. Times are shown in the chapter's time zone.

Every form has four built-in fields: full name, the name they go by (optional), email and photo. The rest are questions. Each has a label, optional help text, a type (short text, long text or single choice), whether it's required, and who sees the answer: **brothers** or **chairs only**. Chairs can add, edit, reorder and remove questions.

Saving creates a new version. Earlier registrations keep the version they answered.

### Starting form

| #   | Question                                                                                          | Type   | Required | Seen by  |
| --- | ------------------------------------------------------------------------------------------------- | ------ | -------- | -------- |
| 1   | Major (or "Undecided")                                                                            | Short  | Yes      | Brothers |
| 2   | Expected graduation term and year                                                                 | Short  | Yes      | Brothers |
| 3   | Phone number, for day-of changes                                                                  | Short  | No       | Chairs   |
| 4   | What are you hoping to get out of AKPsi? (2 to 4 sentences)                                       | Long   | Yes      | Brothers |
| 5   | Tell us about something you've worked on or been part of that you're proud of. (2 to 4 sentences) | Long   | Yes      | Brothers |
| 6   | What could you talk about for an hour?                                                            | Short  | Yes      | Brothers |
| 7   | How did you hear about us? Friend or brother, tabling, Instagram, class, other                    | Choice | No       | Chairs   |
| 8   | Is there anything that would make our events easier for you to attend?                            | Long   | No       | Chairs   |

The photo prompt reads: "A clear photo of just you, so brothers can recognize you."

The script fills in the chapter's name in question 4, so AKPsi isn't hardcoded. Brothers have no screens yet in this phase; the setting matters once answers are copied into a voting room.

## Registering

```
Form                      Code                      Done
┌────────────────────┐    ┌────────────────────┐    ┌────────────────────┐
│ AKPsi              │    │ Check your email   │    │ You're registered  │
│ Spring 2027        │    │ We sent a code to  │    │ (photo) Marcus     │
│ Full name  [     ] │    │ marcus@school.edu  │    │                    │
│ Email      [     ] │ →  │ [ _ _ _ _ _ _ ]    │ →  │ [Edit my answers]  │
│ Photo  [Add photo] │    │ Send again         │    │ [Withdraw]         │
│ …                  │    │ Wrong email? Back  │    │ Events appear here │
│ [ Register ]       │    │ Check spam too     │    │ soon               │
└────────────────────┘    └────────────────────┘    └────────────────────┘
```

1. The browser shrinks the photo to at most 1,200 pixels and saves it as a JPEG, which removes location data.
2. Form, photo and Turnstile token go in **one request**, so there is no open upload address. The server checks the deadline, answers, file type and size (5 MB at most).
3. The submission is saved in `pending_registration`, and a code is emailed. Chairs don't see it yet.
4. A correct code turns it into a PNM and signs that browser in until the cycle closes.

**If the email is already registered,** the response looks the same. After the code, the PNM sees their existing registration, and the new submission is discarded. They can edit it from there.

**Coming back on another device:** `/me/:cycleId` asks for the email and sends a code if it is registered.

**Editing** is allowed until the deadline. Email can't be changed. **Withdrawing** is always allowed, keeps the record until normal erasure, and shows the status to chairs.

Codes are six digits, last 10 minutes and allow five attempts, counted in the database so parallel guesses can't exceed it. They are stored as an HMAC, because a plain hash of six digits is easy to reverse. A new code can be sent after 60 seconds, up to ten a day per email at each chapter, with no more than five asked for from one network, so a stranger can't use up someone's day. A code is only created when its email can be sent, because each new code allows five more guesses. Registrations are erased 360 days after the deadline. Each chapter has a daily email cap, and chairs see a warning near it.

The page shows the privacy notice before the Register button: what is collected, who sees it, when it is erased and whom to contact.

## For chairs

- **Share:** the link, a QR code to download, and whether the form is open.
- **List:** photo, name, major and time registered, with search. Opening one shows everything.
- **Export:** CSV using the existing formula-safe `toCsv`. It needs a sign-in from the last 15 minutes and is logged.
- **Erase:** removes a PNM, their photo and answers after a confirmation. It is logged by id.

The daily job removes pending submissions and their photos after seven days.

## Data

Uses `chapter`, `membership`, `membership_role`, `invitation`, `audit_log`, `cycle`, `registration_form`, `person`, `pnm`, `pending_registration`, `pnm_code`, `pnm_session`, `photo` and `email_count` from the database design, plus Better Auth's tables. It adds `chapter.time_zone` and `preferred_name` on `pnm` and `pending_registration`. Other tables wait until they are needed.

## When things go wrong

| Problem                          | What the PNM sees                                                              |
| -------------------------------- | ------------------------------------------------------------------------------ |
| The email doesn't send           | "We couldn't send your code. Try again in a minute." The form stays filled in. |
| The code is wrong or expired     | Which of the two it is, and a way to send another                              |
| The photo can't be read          | A request to choose a JPEG or PNG, with nothing else lost                      |
| The deadline passed while typing | "Registration closed at 11:59 PM", with the chapter contact                    |
| The connection drops             | Everything except the photo is kept in the tab                                 |

## Testing

- The current test suite passes unedited.
- Tenant tests cover every chapter route, using two chapters.
- Registration tests cover double submission, two submissions at once, a stranger using someone's email, late submission, guess limits, false file types and oversized files.
- Chair-only answers, emails and phone numbers never appear in a response to anyone but a chair or that PNM.
- A browser test registers someone from start to finish.
- By hand: real iPhone and Android phones, including an iPhone's default photo format, and codes sent to real school inboxes.

## Needed from Jacob

| What                                                                      | By when                                |
| ------------------------------------------------------------------------- | -------------------------------------- |
| A Resend account, and DNS records for a sending address under `monck.dev` | Before the deployed sign-in test       |
| A Turnstile widget for `ballot.monck.dev`                                 | Before public registration is deployed |
| The chairs' email addresses                                               | Before the pilot                       |
| A contact name and email for the privacy notice                           | Before the pilot                       |
| Workers Paid                                                              | Before real PNMs register              |
| First rush event date, and any eligibility rules                          | As soon as known                       |

## Left to the builder

File layout within the folders already planned, exact API shapes, component structure, visual details within Ballot's current style, and email wording.
