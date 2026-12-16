# 11. Testing strategy

## Approach

Most tests keep running where they do now: Vitest inside the Workers runtime, with real Durable Objects and local D1. Browser tests are added only for what that can't cover. Each phase writes its tests with its code.

| Kind        | Tool                             | Covers                                                     |
| ----------- | -------------------------------- | ---------------------------------------------------------- |
| Unit        | Vitest                           | Permissions, check-in times, email cleaning, ranking, reducers |
| Integration | Vitest with the Workers plugin   | Routes, D1, rooms, sockets, R2, the daily job              |
| Browser     | Playwright, new (**proposed**)   | Registration, sign-in with a virtual passkey, voting       |
| Load        | `scripts/simulate.mjs`, extended | Signed-in sessions and check-in bursts                     |
| People      | Rehearsals                       | Speed, confusion, venue conditions                         |

## Standalone rooms don't change

`test/room.test.ts` and `test/elections.test.ts` pass without edits through every phase. A change that needs them edited is a change in behavior, and must be agreed first.

## Tenant isolation

Two chapters with matching data are created for every run. One table lists every chapter route, and for each the tests check:

- no sign-in gives 401
- a member of the other chapter gives 404
- a role that is too low gives 403
- an id from the other chapter, inside the right chapter's route, gives 404
- a PNM sign-in is refused

A further test fails if a registered route is missing from the table. Database tests confirm that cross-chapter links are rejected by foreign keys. The same checks cover sockets, photos and exports.

## Sign-in

- Expired, reused and wrong codes fail, and 20 guesses at once never pass the attempt limit.
- An invitation fails for a different email, after expiry and on second use. Two people accepting at once create one membership.
- A revoked sign-in fails on the next request.
- Deactivating a member closes their open socket, and they can't reconnect.
- A wrong or missing `Origin` is refused for changes and upgrades.
- Identity headers sent by a client are ignored.
- The last administrator can't be removed.
- Sensitive actions fail with an old sign-in.

## Registration and events

- The same email twice gives one PNM, including when both arrive together.
- An unverified submission never creates or changes a PNM, including for someone who registered in an earlier cycle.
- Late registration is refused by the server, not just hidden.
- Check-in works from 30 minutes before an event until 30 minutes after it, then fails. Opening the page checks nobody in.
- Someone who signs up at an event is checked in when their code is accepted, even if check-in closed while they waited.
- Someone let in with a mistyped email: its real owner never sees their details.
- Importing the same file twice adds nobody, and never changes an existing registration.
- Checking in twice gives one record.
- A room copy contains no restricted answers. Erasing someone removes them from every copy, or fails and erases nothing.
- A PNM can't be joined to another cycle's event.
- An uninvited PNM can't see, find by id or check in to an invite-only event.
- Restricted answers never reach members, and contact details appear in no member response.
- Uploads with a false type or too many bytes are refused.

## Votes and secrecy

- Individual votes appear in no message except the voter's own.
- A chapter host receives no `tally` before a reveal, in patches or in a fresh snapshot.
- A second reveal of the same PNM in one round is refused.
- Votes before `openVoting` are refused.
- Someone off the roster can't join. Absent members don't count as ballots.
- Two sockets for one member can't exceed the Yes limit.
- Comment responses contain only text and tag, and are refused before a PNM is shown, after voting ends and to the projector.
- The projector receives no answers.
- Captured log output contains no votes, comments, codes or email addresses.

## Finalize and recovery

Failures are injected at every step:

| Test                                                 | Expected                                              |
| ---------------------------------------------------- | ----------------------------------------------------- |
| D1 fails on the first attempt                        | Votes erased, outcome kept, a later alarm delivers it |
| D1 saves but the reply is lost                       | The retry leaves one set of rows                      |
| The object is evicted between steps                  | It resumes from storage                               |
| Finalize is called twice, or at once                 | One outcome                                           |
| Expiry comes due while undelivered                   | Nothing is erased                                     |
| D1 fails more times than built-in retries            | It still delivers eventually                          |
| A tie is unresolved                                  | Refused, and no votes are erased                      |
| Any change is tried after Finalize                   | Refused                                               |
| The host reloads or reveals the class after Finalize | Correct, read from the stored outcome                 |
| Finalize is refused after D1 was marked              | D1 returns to live                                    |
| A session is stuck in finalizing                     | The daily job completes it                            |

After each, the room's `vote` table is empty and the D1 totals match those computed before erasure.

## Retention

With a controlled clock, tests confirm that each kind of data goes at its time and not before, that its photo is gone from R2, that counts match what existed, and that running the job twice is harmless. A failure partway leaves work for the next run.

## Migrations

CI applies every D1 migration to an empty database, and to one filled with the previous version's sample data. Room migrations are tested from version 7, with a live standalone room before and after.

## Accessibility

Automated checks run on each main screen. By hand: a screen reader pass on registration and voting, keyboard-only use of chair screens, large text, and reduced motion.

## Before each release

Run the existing checks from the README, the new browser tests, and a short smoke test in staging. Before Fall 2027, add the full rehearsal described in the [roadmap](09-roadmap.md).
