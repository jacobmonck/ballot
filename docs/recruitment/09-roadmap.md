# 9. Roadmap

Sizes are relative to each other. They aren't calendar estimates.

```mermaid
flowchart LR
  P0[0 Foundations] --> P1[1 Spring pilot]
  P1 --> P2[2 Rush tools]
  P0 --> P3[3 Chapter voting]
  P2 --> P3
  P3 --> P4[4 Bids and launch]
```

Phase 3's room changes can start after Phase 0. Comments and the full member list come from Phase 2.

## Phase 0: Foundations (medium)

- Stay on `ballot.monck.dev`. The product domain and passkeys come later, before Phase 2 invites every member.
- Add a staging environment, D1 and migrations in the deploy workflow.
- Deploy a throwaway Better Auth test and settle the questions below.
- Choose the email provider, router and validation library.

**Done when:**

- Email codes work on the deployed test, on an iPhone and an Android phone. A passkey also works there, as a check on the library only.
- No request hangs across repeated cold starts and cancelled requests.
- Bundle size, startup and CPU time are measured and within Workers limits.
- Better Auth's SQL can be committed as a normal migration, or another method is chosen.
- A migration and a Worker rollback have both been rehearsed in staging.

**If it fails:** build the small sign-in module described in [Authentication](05-auth-and-authorization.md).

## Phase 1: Spring pilot (large)

- Chapter creation and role invitations by script, with a page to accept an invitation and sign in.
- The privacy notice, reviewed before any real PNM registers.
- Daily cleanup of pending registrations, and erasure of one PNM on request.
- One cycle, its form, registration with email code and photo.
- Events, a printed code for each, sign-up at the door, the helper list and live attendance.
- CSV import and export.
- Copying PNMs into a standalone room.

**Done when:**

- A stranger can register on their phone in under three minutes without help.
- In a rehearsal, 30 people check in with the printed code without a line forming.
- Registering, checking in or importing twice creates no duplicates.
- A helper can complete check-in when email is unavailable.
- A copied standalone room runs a full voting night, with photos, and contains no restricted answers.
- Erasing a PNM also removes them from copied rooms.
- Every new route passes the tenant isolation tests, even with one real chapter.

**Order of work:** registration first, then check-in, then the room copy. Each is useful alone.

**Fallback:** spring rush may begin before this is ready. The chapter then uses its current form and today's CSV import, and the pilot covers whichever events remain. Nothing is rushed into production to meet a date.

**Afterwards:** review what PNMs and helpers struggled with before starting Phase 2.

## Phase 2: Rush tools (large)

- The product domain, with passkeys turned on.
- Member invitations, roles and deactivation.
- PNM directory and profiles.
- Interactions and comments, with moderation.
- Invite-only events and responses.
- Coverage view for chairs.

**Done when:**

- A member logs an interaction in 15 seconds or less in a timed test with real members.
- Members can't read others' comments outside a session through any route.
- An uninvited PNM can't learn that an invite-only event exists.
- A deactivated member loses access on their next request.

## Phase 3: Chapter voting (large)

- Trusted identity for sockets, and the roster.
- The discussion step and hidden live totals.
- Comments on the ballot.
- The projector key exchange.
- Finalize, delivery, retries and the new alarm.

**Done when:**

- The existing room and election tests pass unedited.
- Individual votes can't be found in any response, log or D1 table.
- A forced D1 failure at each step of Finalize still ends with exactly one correct result.
- A room with an undelivered result survives past its expiry time.
- The simulator runs a 200-person session from start to Finalize.

**Highest risk:** the alarm change, because a mistake there destroys data. It ships first, alone, with standalone behavior unchanged.

## Phase 4: Bids and launch (medium)

- Bid list, changes with reasons, and manual status tracking.
- Invitations for accepted PNMs.
- The full retention schedule and cycle statistics. No spring data reaches its first deadline before this ships, as long as the spring cycle closes less than a year earlier.
- The audit log screen, branding and the installable app.

**Done when:**

- A complete made-up cycle runs in staging, from registration to erasure.
- Retention is proven by moving the clock forward in tests.
- A D1 restore has been rehearsed.
- The privacy notice has been reviewed again, now covering comments and voting.
- A mock voting night has been held with at least 20 members on their own phones.

## Launch: Fall 2027

Freeze features two weeks before rush. Don't deploy during an event or a voting session. Keep standalone rooms as the backup for voting night, with a CSV exported that afternoon.

## Requirements by phase

| Phase | Requirements |
| ----- | ------------ |
| 1     | R1 to R12    |
| 2     | R13 to R19   |
| 3     | R20          |
| 4     | R21 to R25   |

Parts of R13 and R23 move into Phase 1: accepting invitations, and cleaning up pending registrations.
