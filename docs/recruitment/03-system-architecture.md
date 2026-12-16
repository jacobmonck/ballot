# 3. System architecture

## Overview

Ballot stays one Worker, one repository and one deploy. It gains a D1 database for permanent records and a daily scheduled job.

```mermaid
flowchart LR
  PNM[PNM phone] -->|HTTPS| W
  M[Member phone] -->|HTTPS and WebSocket| W
  C[Chair laptop] -->|HTTPS and WebSocket| W
  P[Projector] -->|WebSocket| W
  W[Worker: routes, auth, recruitment] --> D1[(D1)]
  W --> R2[(R2)]
  W -->|trusted identity| DO[VotingRoom]
  DO -->|final totals| D1
  W --> E[Email provider]
  CRON[Daily job] --> D1
  CRON --> R2
  CRON -->|retry| DO
```

## Who owns what

| Data                                             | Owner                         | Notes                                        |
| ------------------------------------------------ | ----------------------------- | -------------------------------------------- |
| Users, sign-in sessions, passkeys                | D1, tables run by Better Auth |                                              |
| Chapters, memberships, roles, invitations        | D1                            |                                              |
| Cycles, PNMs, events, attendance, comments, bids | D1                            |                                              |
| Votes while a session runs                       | The room                      | Never copied anywhere else                   |
| What is on screen, who has joined, live totals   | The room                      |                                              |
| PNM name, photo and answers during a session     | Copied from D1 into the room  | A snapshot taken when the session is created |
| Final totals and ranking                         | D1, once the room delivers it | The room owns them until D1 confirms         |
| Photo files                                      | R2                            | D1 decides who may see them                  |
| Standalone rooms                                 | The room                      | They never touch D1                          |

## Code layout

**Proposed.** Feature folders, with no new framework:

```
src/worker/
  index.ts            top-level routing; existing room routes stay here
  http.ts             JSON responses, body parsing, errors, Origin check
  auth/               Better Auth setup, sign-in guards, PNM sessions
  chapters/           chapters, memberships, invitations, audit log
  recruitment/        cycles, forms, PNMs, events, attendance, comments, bids
  sessions/           creating, joining and finalizing chapter voting sessions
  scheduled.ts        retention and reconciliation
  room.ts, positions.ts, schema.ts, validate.ts, photos.ts   extended in place
migrations/           D1 migrations, applied by Wrangler
```

The hand-written router is fine for five routes but not for dozens. **Proposed:** adopt Hono for `/api/chapters`, `/api/apply` and `/api/pnm`, and leave the existing room routes alone. Validate new request bodies with a schema library such as Zod; leave the socket validators as they are. Both choices are confirmed in the Phase 0 design.

## Requests

Every chapter request passes the same steps in the same order:

1. Check `Origin` on anything that changes data.
2. Load the sign-in session from D1.
3. Load the caller's active membership for the chapter in the route. No membership gives the same 404 as a chapter that doesn't exist.
4. Check the role.
5. Validate the body.
6. Call a data function whose first argument is the chapter scope.

## Check-in

| Option                                  | For                                      | Against                                                   |
| --------------------------------------- | ---------------------------------------- | --------------------------------------------------------- |
| **A printed code per event (chosen)**   | No screen; normal camera app; no line    | A photo of it can be shared                               |
| Rotating code on a screen               | Harder to share                          | Needs a screen at every event                             |
| One printed code for the whole rush     | Print once                               | Depends on the schedule being right                       |
| Helper scans each PNM's personal code   | Hard to fake                             | Line forms behind helpers; needs camera access in the app |
| Helper taps names                       | Works with nothing                       | Slow for a crowd, but a good fallback                     |

Each event has an unguessable token, and its printed code opens `/e/:token`. Opening the page checks nobody in: the PNM taps a button, so link previews and reloads don't count. Check-in is open from 30 minutes before the event until 30 minutes after it. The attendance row is unique per event and PNM, so checking in twice changes nothing.

While check-in is open, the same page takes new registrations, whatever the cycle's dates. The submission remembers its event, so accepting the emailed code registers the person and checks them in together. Helpers can correct anything from a searchable list, and can let in someone whose code never arrives.

Attendance screens refresh every few seconds over HTTP. A live socket isn't worth building for this.

Someone determined could send the code to a friend. That is acceptable, since attendance runs on trust and decides nothing by itself. The full rules are in the [events design](../superpowers/specs/2026-12-15-events-check-in-design.md).

## Photos

- PNMs upload through the Worker. The browser shrinks the image and re-encodes it, which also removes location data. The server checks size and real file type.
- Chapter photos are stored under `chapter/<chapterId>/<photoId>` and served from `/api/chapters/:chapterId/photos/:photoId` after a membership check.
- They must **not** use the `/photos/` address. The room treats any PNM photo address with that prefix as its own file, and deletes those files on expiry (`photoKeys`, `src/worker/room.ts:572`).

## Copying PNMs into a standalone room

The spring pilot votes in a standalone room, so a chair needs a way to fill one:

1. The Worker creates a room as today and records its code in D1, linked to the cycle.
2. It records which PNM each room entry came from, so erasing someone can always find every copy.
3. It calls a room method with names and **only the answers members may see**. Standalone rooms send every stored answer to phones and the projector, so filtering must happen before the copy. The existing `importPnms` message can't be used, because it rejects stored photo addresses.
4. The chair's browser receives the host key once, saves it as `saveHostKey` does today, and opens the host screen. D1 never stores the key.
5. The browser then asks for photos a few at a time. Each is copied to `<roomCode>/<uuid>` in R2 and attached to its PNM.

If the room refuses a photo, because the PNM has one or has been erased, the copy is deleted. Once copied, the room follows its own 30-day expiry. Erasing a PNM removes them from every copy first, and fails if a room can't be reached.

## Other Cloudflare services

| Service           | Decision | Reason                                                                                                 |
| ----------------- | -------- | ------------------------------------------------------------------------------------------------------ |
| Scheduled Workers | Use      | Retention and stuck finalizations need a daily run                                                     |
| Turnstile         | Use      | Registration and code-sending are public and cost money to abuse                                       |
| Queues            | Not yet  | The room's alarm already gives durable retries for the one job that needs them                         |
| Workflows         | Not yet  | Nothing has several long-running steps                                                                 |
| KV                | No       | Eventual consistency is wrong for sessions and limits, and D1 covers the rest                          |
| Email Sending     | Open     | It was still in beta when checked on 2026-12-15. Resend is the alternative, behind one small interface |

## Delivery

- **Staging:** a separate Wrangler environment with its own D1, R2 bucket, rooms and secrets, using made-up people only.
- **Migrations:** applied before the Worker deploys. Changes are additive, and columns are dropped only in a later release, so rolling back the Worker stays safe.
- **Local development:** Wrangler provides D1 locally. New routes live under `/api`, which Vite already proxies.
- **Logs:** never log bodies, email addresses, codes, comments or votes. Put invitation secrets in the URL fragment, as projector links do today, so they don't reach request logs.

## When parts fail

| Failure                  | Effect                                                                        |
| ------------------------ | ----------------------------------------------------------------------------- |
| D1 is down during voting | People already connected keep voting. New joins and comments fail.            |
| D1 is down at finalize   | The room keeps the result and retries                                         |
| Email is down            | Passkeys still work. Helpers check people in, and let in new sign-ups.        |
| The room restarts        | State is in SQLite and phones reconnect, as today                             |
| A bad deploy             | Roll back the Worker. Data damage is repaired with D1 point-in-time recovery. |
