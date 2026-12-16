# Events, check-in, import and voting rooms: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** PNMs check in to rush events with a printed QR code, new people sign up at the door, and chairs can import PNMs and start a voting room from them.

**Architecture:** New Hono routes in the existing app, backed by one D1 migration. Check-in lives under the PNM cookie's path, and helpers get their own guard. Voting rooms are ordinary `VotingRoom` objects, filled and erased through methods only the Worker can call.

**Tech stack:** Cloudflare Workers, D1, R2, Durable Objects, Hono, Zod, React, TanStack Query, `uqr`, Vitest. No new dependencies.

**Spec:** [events and check-in design](../specs/2026-12-15-events-check-in-design.md)

## Global constraints

- Check-in is open from 30 minutes before the start until 30 minutes after the end.
- Helpers can correct attendance from 30 minutes before the start until 24 hours after the end. Chairs can at any time.
- `test/room.test.ts` and `test/elections.test.ts` pass unedited.
- A code may only be created after `reserveSend` returns `"ok"`. Otherwise guesses become unlimited.
- No response to a helper contains an email or an answer.
- Every chapter route is in the `ROUTES` table of `test/chapters.test.ts`.
- `migrations/0001` and `0002` aren't edited. No new WebSocket messages.
- Nothing is hardcoded to AKPsi.
- Commits use Jacob's git identity, with no `Co-Authored-By` or other attribution lines. Don't push.
- Before each commit, all of these pass: `bun run format:check && bun run lint && bun run typecheck && bun run test`.

## Review focus

Each has a test in the task named.

1. A helper taps **Let them in** just as the person enters their code: one PNM, one attendance row (Task 3).
2. The same person appears in a CSV as `Sam@School.edu` and `sam@school.edu `: one person, last row wins (Task 5).
3. A helper checks in someone a chair erased a moment ago: a clear message, and no server error (Task 2).
4. A chair moves an event's time after the codes are printed, or while someone waits for an email: the old code works at the new time, and the waiting person is still checked in (Task 3).
5. A PNM is erased while a voting room is being created from them: they don't end up in the room (Task 6).

## Files

| File | Responsibility |
| ---- | -------------- |
| `migrations/0003_events.sql` | Every schema change in this plan |
| `src/shared/events.ts` | Check-in window rules, used by both sides |
| `src/shared/importPeople.ts` | Turns CSV rows into people, with reasons for unusable rows |
| `src/worker/recruitment/events.ts` | Chairs' event routes and the public event lookup |
| `src/worker/recruitment/attendance.ts` | Check-in by PNMs and helpers, the list, letting people in |
| `src/worker/recruitment/importPnms.ts` | CSV import and Drive photos |
| `src/worker/recruitment/roomCopies.ts` | Creating rooms from a cycle, and erasing from them |
| `src/worker/rooms.ts` | `claimRoom`, moved out of `index.ts` so both callers share it |
| `src/client/chapter/QrCode.tsx` | The QR canvas, moved out of `CyclePage.tsx` |
| `src/client/chapter/Events.tsx`, `EventFields.tsx`, `EventPoster.tsx` | Chairs' Events tab, the event form, the printed sheet |
| `src/client/chapter/EventPage.tsx` | The live list for helpers and chairs |
| `src/client/chapter/CheckIn.tsx` | What a PNM sees at `/e/:token` |
| `src/client/chapter/ImportPeople.tsx`, `StartRoom.tsx` | Import and voting room screens |
| `test/events.test.ts`, `test/importPeople.test.ts`, `test/roomCopies.test.ts` | Tests |

---

### Task 1: Events and the printed code

**Files:** Create `migrations/0003_events.sql`, `src/shared/events.ts`, `src/worker/recruitment/events.ts`, `QrCode.tsx`, `Events.tsx`, `EventFields.tsx`, `EventPoster.tsx`, `test/events.test.ts`. Modify `src/shared/api.ts`, `src/worker/app.ts`, `src/worker/audit.ts`, `CyclePage.tsx`, `ChairRoutes.tsx`, `test/chapters.test.ts`, `test/apiHelpers.ts`.

**Produces:**

```ts
// src/shared/events.ts
export const CHECK_IN_MARGIN_MS = 30 * 60_000;
export const CORRECTION_MS = 24 * 60 * 60_000;
export type CheckInState = "early" | "open" | "over";
interface Times { startsAt: number; endsAt: number }
export function checkInState(event: Times, now: number): CheckInState; // both edges count as open
export function helperMayCorrect(event: Times, now: number): boolean;

// src/shared/api.ts
export interface EventInfo { id: string; cycleId: string; title: string; description: string; place: string;
  startsAt: number; endsAt: number; here: number }
export interface ChairEvent extends EventInfo { checkInUrl: string } // `${siteOrigins()[0]}/e/${token}`

// src/worker/recruitment/events.ts
export interface EventRow { id: string; chapter_id: string; cycle_id: string; token: string; title: string;
  description: string; place: string; starts_at: number; ends_at: number }
export async function eventByToken(token: string): Promise<EventRow>;         // 404 when missing, any letter case
export async function findEvent(member: Member, id: string): Promise<EventRow>; // scoped to the member's chapter
export const cycleEvents: Hono<MemberEnv>; // at /chapters/:chapter/cycles/:cycle/events

// test/apiHelpers.ts
export async function addEvent(chair: Browser, slug: string, cycleId: string,
  times?: { startsAt?: number; endsAt?: number }): Promise<ChairEvent & { token: string }>; // default: started 10 min ago, lasts 2 h
```

Chair routes: `GET /`, `POST /`, `PUT /:event`, `DELETE /:event`. Body limits: title 1 to 80, place 1 to 120, description up to 1,000, `endsAt > startsAt`. New audit actions: `event.create`, `event.update`, `event.delete`.

- [ ] **Step 1: Write the migration**

```sql
CREATE TABLE event (
  id          TEXT PRIMARY KEY,
  chapter_id  TEXT NOT NULL,
  cycle_id    TEXT NOT NULL,
  token       TEXT NOT NULL UNIQUE,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  place       TEXT NOT NULL,
  starts_at   INTEGER NOT NULL,
  ends_at     INTEGER NOT NULL CHECK (ends_at > starts_at),
  created_at  INTEGER NOT NULL,
  UNIQUE (chapter_id, cycle_id, id),
  FOREIGN KEY (chapter_id, cycle_id) REFERENCES cycle (chapter_id, id)
);
CREATE INDEX idx_event_start ON event (chapter_id, cycle_id, starts_at);

CREATE TABLE attendance (
  chapter_id  TEXT NOT NULL,
  cycle_id    TEXT NOT NULL,
  event_id    TEXT NOT NULL,
  pnm_id      TEXT NOT NULL,
  method      TEXT NOT NULL CHECK (method IN ('code', 'helper')),
  recorded_by TEXT,
  at          INTEGER NOT NULL,
  PRIMARY KEY (event_id, pnm_id),
  FOREIGN KEY (chapter_id, cycle_id, event_id) REFERENCES event (chapter_id, cycle_id, id) ON DELETE CASCADE,
  FOREIGN KEY (chapter_id, cycle_id, pnm_id) REFERENCES pnm (chapter_id, cycle_id, id) ON DELETE CASCADE,
  FOREIGN KEY (chapter_id, recorded_by) REFERENCES membership (chapter_id, id)
);
CREATE INDEX idx_attendance_pnm ON attendance (pnm_id);

ALTER TABLE pnm ADD COLUMN unconfirmed INTEGER NOT NULL DEFAULT 0 CHECK (unconfirmed IN (0, 1));
ALTER TABLE pending_registration ADD COLUMN event_id TEXT REFERENCES event (id) ON DELETE SET NULL;
CREATE INDEX idx_pending_event ON pending_registration (event_id);

CREATE TABLE room_copy (
  room_code  TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL,
  cycle_id   TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (chapter_id, cycle_id) REFERENCES cycle (chapter_id, id),
  FOREIGN KEY (chapter_id, created_by) REFERENCES membership (chapter_id, id)
);
CREATE TABLE room_copy_pnm (
  room_code   TEXT NOT NULL REFERENCES room_copy (room_code) ON DELETE CASCADE,
  pnm_id      TEXT NOT NULL REFERENCES pnm (id) ON DELETE CASCADE,
  room_pnm_id TEXT NOT NULL,
  PRIMARY KEY (room_code, pnm_id)
);
CREATE INDEX idx_room_copy_pnm ON room_copy_pnm (pnm_id);
```

- [ ] **Step 2: Write failing tests**
  - `checkInState` at start − 30 min − 1 ms, start − 30 min, end + 30 min, end + 30 min + 1 ms is `early`, `open`, `open`, `over`.
  - `helperMayCorrect` is true at end + 24 h and false 1 ms later.
  - Creating an event returns a `checkInUrl` that ends in a 12-character token. Updating its title and times leaves the URL unchanged.
  - `endsAt` equal to `startsAt` returns 400.
  - Deleting an event removes its `attendance` rows, and writes one `event.delete` audit row.
  - In `test/chapters.test.ts`, replace `chairOnly: boolean` with `role: "member" | "helper" | "chair"`. An admin without other roles gets 403 from `helper` and `chair` routes; a helper gets 403 only from `chair` routes. Add `event` to `Ids`, to the "their id" pattern, and add the four new routes.
- [ ] **Step 3: Run** `bun run test test/events.test.ts test/chapters.test.ts`. Expected: failures for the missing module and routes.
- [ ] **Step 4: Implement the Worker side.** Make the token as `cycles.post` does: `generateRoomCode() + generateRoomCode()`.
- [ ] **Step 5: Run the same tests.** Expected: pass.
- [ ] **Step 6: Build the screens.** Move the QR canvas into `QrCode({ url, label }: { url: string; label: string })` and use it in `Share`. Add an **Events** tab to `CyclePage` with create, edit and delete. The delete confirmation reads "Delete {title}? {n} check-ins are deleted with it." `EventPoster`, at `/c/:slug/cycles/:cycleId/events/:eventId/print`, shows chapter name, title, date and time in the chapter's time zone, QR, "Scan to check in" and the URL, with a Print button hidden by `print:hidden`. Use black on white. On the deadline field in `CycleFields`, add the help text "To take sign-ups all through rush, set this to the last day."
- [ ] **Step 7: Check in a browser** with `bun run preview`: create an event, then check that the print preview is one page.
- [ ] **Step 8: Commit** `feat: add events with printed check-in codes`

### Task 2: Check-in and the helper list

**Files:** Create `src/worker/recruitment/attendance.ts`, `CheckIn.tsx`, `EventPage.tsx`. Modify `src/worker/auth/guards.ts`, `app.ts`, `events.ts`, `register.ts`, `audit.ts`, `api.ts`, `PnmRoutes.tsx`, `ChairRoutes.tsx`, `MyRegistration.tsx`, `src/client/main.tsx`, tests.

**Consumes:** `EventRow`, `eventByToken`, `findEvent`, `checkInState`, `helperMayCorrect`, `addEvent`.

**Produces:**

```ts
// guards.ts: passes helpers and chairs, otherwise 403 "Only check-in helpers and chairs can do that."
export const requireHelper;

// api.ts
export interface PublicEvent {
  chapter: PublicForm["chapter"]; cycle: PublicForm["cycle"];
  event: Omit<EventInfo, "here">; checkIn: CheckInState;
  applyUrl: string | null;   // set while the cycle itself is open
  form: FormInfo | null;     // set while check-in is open, used by Task 3
  turnstileSiteKey: string;
}
export interface RosterPerson { id: string; name: string; preferredName: string | null; photoUrl: string | null; status: PnmStatus }
export interface Roster { event: EventInfo; people: RosterPerson[] }
export interface Attendance { here: { pnmId: string; at: number }[]; waiting: { id: string; name: string }[] }
// MyRegistration gains:
events: (Omit<EventInfo, "here" | "cycleId"> & { checkedInAt: number | null })[];

// attendance.ts: the statements every way of checking in shares.
// Inserts attendance (ON CONFLICT DO NOTHING) and sets the PNM's status to 'registered'.
export function checkInStatements(event: EventRow, pnmId: string, by: { method: "code" } | { method: "helper"; membershipId: string }): D1PreparedStatement[];
export const chapterEvents: Hono<MemberEnv>; // at /chapters/:chapter/events, behind requireMember and requireHelper
```

| Route | Does |
| ----- | ---- |
| `GET /api/events/:token` | Returns `PublicEvent`. Add `events` to `APP_ROUTES` and to the `limitPublic` paths |
| `POST /api/pnm/:cycle/check-in` with `{ event: token, rejoin?: boolean }` | Returns `{ at }` |
| `GET /chapters/:chapter/events` | `EventInfo[]` from cycles with no `closed_at`, nearest to now first |
| `GET /chapters/:chapter/events/:event` | `Roster` |
| `GET /chapters/:chapter/events/:event/attendance` | `Attendance`, with `waiting` empty until Task 3 |
| `PUT /chapters/:chapter/events/:event/attendance/:pnm` with `{ rejoin?: boolean }` | Checks in as a helper, returns `{ at }` |
| `DELETE` on the same path | Undoes it, and writes an `attendance.undo` audit row |

Errors: 403 `check_in_closed` outside the window; 409 `withdrawn` when the PNM has withdrawn and `rejoin` isn't true; 404 for an event in another cycle. `/chapters/:chapter/photos/*` changes to `requireHelper`.

- [ ] **Step 1: Write failing tests**
  - A signed-in PNM checks in and gets the time. A second call returns the same `at`, and `attendance` has one row. Two calls at once also leave one row.
  - Early and over events return 403 `check_in_closed`. An event from another cycle returns 404.
  - A withdrawn PNM gets 409, then succeeds with `rejoin: true`, and their status is `registered`. The same holds for a helper.
  - A helper can check in at end + 23 h but not at end + 25 h. A chair can at end + 25 h. Undo follows the same rule, and adds one `attendance.undo` row.
  - The roster, attendance and event list bodies, read as text by a helper, contain neither the PNM's email nor `"answer to "`.
  - Checking in an erased PNM as a helper returns 404 with "They're no longer registered."
  - `GET /api/pnm/:cycle` lists the cycle's events with `checkedInAt` set only for the attended one.
  - Add the five new routes and the photo route to `ROUTES` as `helper`.
- [ ] **Step 2: Run** `bun run test test/events.test.ts test/chapters.test.ts`. Expected: fail with 404s.
- [ ] **Step 3: Implement the Worker side.**
- [ ] **Step 4: Run the tests.** Expected: pass.
- [ ] **Step 5: Build `CheckIn` at `/e/:token`.** Load `PublicEvent`, then `GET /api/pnm/:cycle` to see whether this phone is signed in. Show the states in the spec's table. "I've registered" reuses the email and code steps from `MyRegistration`'s `ComeBack`, and checks in once the code is accepted. Never check in on load. A missing event reads "This code doesn't work any more. Ask someone at the event." "I'm new" arrives in Task 3; until then show `applyUrl` if set.
- [ ] **Step 6: Build `EventPage` at `/c/:slug/events/:eventId`** as sketched in the spec. Attendance refetches every 5 seconds. The roster refetches every 60 seconds, and at once when attendance names an unknown id. Confirm before checking in someone withdrawn. Let `ChapterFrame` admit helpers, whose landing page is the event list. Chairs reach the page from the Events tab.
- [ ] **Step 7: Show events on `MyRegistration`** in place of "Events appear here soon".
- [ ] **Step 8: Check in a browser** with two profiles, one as a helper and one as a PNM: scan to check in, and see it appear within 5 seconds.
- [ ] **Step 9: Commit** `feat: check PNMs in by code or from the helper list`

### Task 3: Sign-up at an event, and letting people in

**Files:** Modify `register.ts`, `codes.ts`, `attendance.ts`, `events.ts`, `audit.ts`, `api.ts`, `Apply.tsx`, `CheckIn.tsx`, `CodeStep.tsx`, `EventPage.tsx`, `test/events.test.ts`, `test/chapters.test.ts`, `test/apiHelpers.ts`.

**Consumes:** `checkInStatements`, `PublicEvent.form`, `Attendance.waiting`.

**Produces:**

```ts
// api.ts. codeId is null when the submission was saved but no code exists. Only event sign-ups return emailed: false.
export interface CodeSent { codeId: string | null; emailed: boolean }
// register.ts, used by POST /apply/:token (event null) and POST /events/:token/register
export async function holdSubmission(c: Context, cycle: CycleWithChapter, event: EventRow | null): Promise<Response>;
```

`POST /chapters/:chapter/events/:event/waiting/:pending` lets someone in. New audit action: `attendance.let_in`.

Rules the tests pin down:

- **Who may submit.** `event === null` keeps `requireOpen`. With an event, check-in must be open and `closed_at` null; the cycle's dates don't matter.
- **Email trouble with an event.** On `chapter_cap`, save the submission without creating a code and return `{ codeId: null, emailed: false }`. If sending fails, keep the disabled code as today and return `{ codeId, emailed: false }`. Without an event, both stay errors. `too_soon` and `too_many` are refused either way.
- **Resend** for a submission with an event works while the cycle is open or until 10 minutes after check-in closes.
- **Verify with a submission.** Replace the `pnm` insert's `DO NOTHING` with an update of name, preferred name, photo, form version and answers, `source = 'form'`, `unconfirmed = 0`, only `WHERE pnm.unconfirmed = 1`, `RETURNING id`. `existing` is true when it returns no row. If the submission has an event, add attendance and set the status to `registered` in the same batch, whether or not check-in is still open.
- **Verify without a submission** clears `unconfirmed` and sets `person.email_verified_at`.
- **Let-in people get no plain sign-in codes.** `sendIfRegistered` and the session insert for a plain code skip rows where `unconfirmed = 1 AND source = 'form'`.
- **Letting in** runs one batch: insert the person without `email_verified_at`, insert the PNM with `unconfirmed = 1` or keep the existing one, then `checkInStatements`, then the audit row. The submission and its code stay, so the waiting phone's code still works.
- **`waiting`** holds the newest submission per email for this event, leaves out emails already checked in, and is empty unless check-in is open.

- [ ] **Step 1: Add the helper** `submitAtEvent(browser, eventToken, submission?)` to `test/apiHelpers.ts`, with the form taken from `GET /api/events/:token`.
- [ ] **Step 2: Write failing tests**
  - After the cycle's deadline, `/apply` still refuses and `/events/:token/register` accepts. Entering the code gives one PNM with `method = 'code'` attendance.
  - Outside the check-in window, event sign-up returns 403 `check_in_closed`.
  - Move the event to yesterday between submitting and verifying: the person is still checked in. Move an event that was over to now: its original token works.
  - An already registered email keeps its old name and is checked in.
  - With `EMAIL_DAILY_CAP` used up, sign-up returns 201 with `codeId: null`, `pnm_code` is empty, and the name is in `waiting`.
  - With email failing, sign-up returns 201 with `emailed: false`, and the name is in `waiting`.
  - Letting in gives `unconfirmed = 1`, `method = 'helper'`, one `attendance.let_in` row, and an empty `waiting`.
  - After letting in, the waiting phone's original code confirms the email and signs it in.
  - After letting in, "I've registered" with that email sends nothing. A new submission with that email, once confirmed, replaces the name and photo and keeps the attendance.
  - Run letting in and verifying with `Promise.all`: one `pnm` row and one `attendance` row.
  - A pending id from another event returns 404. Letting in after check-in closes returns 403.
  - Add the new route to `ROUTES` as `helper`.
- [ ] **Step 3: Run** `bun run test test/events.test.ts test/registration.test.ts`. Expected: the new tests fail and the old ones pass.
- [ ] **Step 4: Implement the Worker side.** Run the tests again. Expected: pass.
- [ ] **Step 5: Build the screens.** Export `Form` from `Apply.tsx` with a `submitTo` path and an `onDone` callback, and use it for "I'm new" in `CheckIn`. With `emailed: false`, show "We couldn't email you a code. Ask someone at the check-in table to let you in." During an event, the code step adds "No email? Ask someone at the check-in table." Add **Waiting for a code** to `EventPage`. In the form's privacy notice, add that the chapter records which events the person comes to.
- [ ] **Step 6: Check in a browser:** sign up at an event past the deadline, then again with Mailpit stopped and let the person in.
- [ ] **Step 7: Commit** `feat: let people sign up at an event`

### Task 4: Attendance for chairs

**Files:** Modify `pnms.ts`, `api.ts`, `Registrations.tsx`, `test/chapters.test.ts`.

**Produces:** `PnmRow` gains `events: number`, `imported: boolean` and `unconfirmed: boolean`. `PnmDetail` gains `attended: { title: string; at: number }[]`.

- [ ] **Step 1: Write failing tests.** After one check-in, the list shows `events: 1`, and the detail names the event. The export has one column per event, headed by its title and ordered by start, with `Yes` or `No`. Two events with the same title give two columns. Erasing a PNM removes their attendance.
- [ ] **Step 2: Run** `bun run test test/chapters.test.ts`. Expected: fail.
- [ ] **Step 3: Implement, then run again.** Expected: pass.
- [ ] **Step 4: Update `Registrations.tsx`:** show the event count, the events attended, and an **Imported** or **Email not confirmed** label on unconfirmed people.
- [ ] **Step 5: Commit** `feat: show attendance with registrations`

### Task 5: CSV import

**Files:** Create `src/shared/importPeople.ts`, `src/worker/recruitment/importPnms.ts`, `ImportPeople.tsx`, `test/importPeople.test.ts`. Modify `src/worker/photos.ts` (export `download`), `app.ts`, `audit.ts`, `api.ts`, `CyclePage.tsx`, `test/chapters.test.ts`.

**Produces:**

```ts
// src/shared/importPeople.ts
export const MAX_IMPORT_ROWS = 500;
export type ImportColumn = "name" | "email" | "photo" | "ignore" | `question:${string}`;
export interface ImportPerson { email: string; name: string; photoUrl: string | null; answers: Answers }
export interface ImportResult { people: ImportPerson[]; repeated: number; unusable: { row: number; reason: string }[] }
export function guessImportColumn(header: string, questions: Question[]): ImportColumn;
export function buildPeople(rows: string[][], columns: ImportColumn[]): ImportResult; // row is the spreadsheet row, header = 1

// api.ts
export interface ImportSummary { added: number; existing: number; people: { email: string; pnmId: string | null; needsPhoto: boolean }[] }
```

Routes under `/chapters/:chapter/cycles/:cycle/pnms`, both for chairs: `POST /import` with `{ preview: boolean, people: Omit<ImportPerson, "photoUrl">[] }`, and `POST /:pnm/photo` with `{ url }`, which returns a `PhotoImportResult` status. New audit action: `pnm.import`, with the cycle as its target. `audit_log` has no count column, so store the count in the target as `{cycleId}:{count}`.

- [ ] **Step 1: Write failing tests**
  - Guessing: a header equal to a question's label, ignoring case and spaces, gives that question. "Email Address" gives `email`. Others follow `guessColumn`, with an unmatched question becoming `ignore`.
  - `Sam@School.edu` and `sam@school.edu ` become one person with the last row's answers, and `repeated` is 1.
  - Reasons: "No name", "No email", "That email isn't valid", "The name is too long", "An answer is too long". Limits are `MAX_PERSON_NAME` and `MAX_LONG_ANSWER`.
  - Preview writes nothing. Importing adds rows with `source = 'import'` and `unconfirmed = 1`, sends no email, and keeps a choice answer that isn't an option.
  - Importing twice adds nobody the second time. A confirmed registration keeps its name and answers.
  - 501 people returns 400. One invalid person in the request saves nobody.
  - An imported person who checks in, then registers through the form, has the form's name, `source = 'form'`, and keeps their attendance.
  - An imported person can use "I've registered", which clears `unconfirmed`.
  - The photo route refuses any URL where `isDrivePhoto` is false, stores a JPEG from a mocked Drive response, and leaves an existing photo alone.
  - Add both routes to `ROUTES` as `chair`.
- [ ] **Step 2: Run** `bun run test test/importPeople.test.ts test/chapters.test.ts`. Expected: fail.
- [ ] **Step 3: Implement.** Write people and PNMs with `INSERT … SELECT … FROM json_each(?1)` in one batch, so 500 rows take a few statements. Refuse a body over 1.5 MB with "That's too much text for one import. Split the file." Check fetched photos with `readPhoto`, then set `photo_id` only `WHERE photo_id IS NULL`, and erase the new file if no row changed.
- [ ] **Step 4: Run again.** Expected: pass.
- [ ] **Step 5: Build `ImportPeople`**, opened from the Registrations tab: upload or paste, match columns, preview counts and unusable rows, import, then copy photos with four at a time and the retry rules from `PhotoImport.tsx`. Share that file's `saveOne` retry loop instead of copying it.
- [ ] **Step 6: Check in a browser** with `docs/sample-pnms.csv` plus an email column.
- [ ] **Step 7: Commit** `feat: import PNMs from a CSV`

### Task 6: Voting rooms and erasure

**Files:** Create `src/worker/rooms.ts`, `src/worker/recruitment/roomCopies.ts`, `StartRoom.tsx`, `test/roomCopies.test.ts`. Modify `src/worker/index.ts`, `room.ts`, `pnms.ts`, `scheduled.ts`, `app.ts`, `audit.ts`, `api.ts`, `CyclePage.tsx`, `Registrations.tsx`, `test/chapters.test.ts`.

**Produces:**

```ts
// rooms.ts
export async function claimRoom(env: Env): Promise<{ code: string; hostKey: string } | null>;
// room.ts, called only by the Worker
async loadCopies(pnms: { id: string; name: string; answers: QA[] }[]): Promise<void>;
async attachPhoto(pnmId: string, photoUrl: string): Promise<boolean>; // false if gone or already has one
async removePnm(pnmId: string): Promise<void>;                        // nothing to do counts as success
// roomCopies.ts
export async function eraseFromRooms(pnmId: string): Promise<void>;   // also deletes its room_copy_pnm rows; throws if a room fails
// api.ts
export interface RoomCopy { code: string; createdAt: number }
export interface RoomStarted { code: string; hostKey: string; pnmIds: string[] } // those with a photo to copy
```

Chair routes under `/chapters/:chapter/cycles/:cycle/rooms`: `GET /`, `POST /` with `{ pnmIds: string[] }` (1 to 500), and `POST /:code/photos` with `{ pnmIds: string[] }` (1 to 10), which returns `{ failed: string[] }`. New audit action: `room.create`.

`removePnm` in `setup` deletes the row, renumbers `ordinal` from 1 and lowers `yes_budget` to the new count if it is higher. In any other phase it sets the name to `Removed person`, the photo to null and the answers to `[]`, and keeps votes. Both delete the R2 photo and call `broadcastSnapshots`. Neither calls `keepAlive`.

- [ ] **Step 1: Write failing tests**
  - A room made from two PNMs, joined as host over a WebSocket, shows `Marcus Reed (Marc)` and only answers with the `members` audience. The whole snapshot contains no email and no chairs-only answer.
  - Change a question to chairs-only and save the form, then create a room from a PNM who answered the older version: the answer is absent.
  - Withdrawn PNMs and ids from another chapter are refused with 400.
  - Photos: the room's photo address serves the bytes from a different R2 key than the chapter's.
  - Erasing before voting removes the person from the host's snapshot. Erasing after `setFocus` and a vote shows `Removed person` with the tally unchanged, and the room's photo is gone from R2.
  - Erasing succeeds when the room has expired, and when the host has replaced the list. If `removePnm` throws, erasing returns 500 and the PNM still exists.
  - Delete a PNM's `room_copy_pnm` row after it is written but before `loadCopies` runs: they aren't in the room afterwards.
  - The daily job removes a 361-day-old PNM from their room before deleting them, and deletes `room_copy` rows whose room is gone. If the room fails, that PNM stays for the next run and the others are deleted.
  - Add the three routes to `ROUTES` as `chair`.
- [ ] **Step 2: Run** `bun run test test/roomCopies.test.ts test/chapters.test.ts`. Expected: fail.
- [ ] **Step 3: Implement.** Create a room in this order: claim it, insert `room_copy` and `room_copy_pnm`, `loadCopies`, then call `removePnm` for anyone whose `room_copy_pnm` row has gone. That order means an erase can always find the room. Use the preferred name in brackets only if the result fits in 80 characters. In `pnms.delete`, call `eraseFromRooms` before anything else. In `cleanUp`, call it for up to 300 expiring PNMs, catching each failure, and add `NOT EXISTS (SELECT 1 FROM room_copy_pnm WHERE pnm_id = pnm.id)` to the existing delete.
- [ ] **Step 4: Run the whole suite** with `bun run test`. Expected: pass, with `git diff master --stat -- test/room.test.ts test/elections.test.ts` empty.
- [ ] **Step 5: Build `StartRoom`**, opened from the Registrations tab: a "came to at least" filter, checkboxes and a count. After creating, call `saveHostKey`, show **Open the host screen** (new tab) at once, and copy photos 10 at a time with progress and retry on the same page. Say "Run the vote from this device." List earlier rooms with their dates. Extend the erase confirmation with "Files someone already downloaded aren't affected."
- [ ] **Step 6: Check in a browser:** start a room, vote from a second profile, erase someone mid-vote, and see both screens update.
- [ ] **Step 7: Commit** `feat: start a voting room from a cycle`

### Task 7: Docs and a full run

**Files:** Modify `docs/recruitment/` 02, 03, 04, 05, 06, 09, 10, 11, 12, and `README.md`.

- [ ] **Step 1: Update the planning docs.** Mark D13 as replaced on 2026-12-15 by a printed code for each event, with the reason that attendance runs on trust. Find the rest with `grep -rniE 'rotat|door code|/door|check-in token' docs/recruitment README.md`. Answer open questions 5 and 9. Add the new columns and tables to document 04.
- [ ] **Step 2: Describe events, import and voting rooms in the README**, including the `helper` role in the operator command.
- [ ] **Step 3: Run the full flow once** against `bun run preview`: event, poster, door sign-up, helper, import, room, erase.
- [ ] **Step 4: Run every check,** plus `bun run build` and `bun audit`.
- [ ] **Step 5: Commit** `docs: describe events and check-in`

## Not covered here

Real phones, a 30-person rehearsal and deployment need Jacob and the production setup.
