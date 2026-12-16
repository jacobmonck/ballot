# 10. Decision records

**Accepted** means settled on 2026-12-15. Jacob chose D6, D7 and D9 directly. The other accepted records are recommendations that he accepted by approving the plan, so they are easier to reopen. **Proposed** means it is a recommendation to confirm in a phase design.

## D1. Keep one Worker and add D1

**Accepted.** Permanent data goes in D1, and the Worker stays a single deploy.

- **Alternatives:** one Durable Object per chapter, which isolates tenants strongly but makes cross-chapter sign-in and reporting harder; an external Postgres, which adds a provider and cost.
- **Consequences:** one database is shared by all chapters, so isolation depends on our code and keys. D1's 10 GB limit is far away, since photos live in R2.

## D2. Extend `VotingRoom`

**Accepted.** Chapter sessions and standalone rooms share one class with a `kind`.

- **Alternatives:** a second class, which isolates risk but duplicates the voting rules; voting in D1, which loses live coordination.
- **Consequences:** `room.ts` grows, and every change risks standalone rooms. The current tests are the guard and must not be edited to pass.

## D3. The Worker authenticates, and the room trusts it

**Accepted.** Sign-in and membership are checked before the socket upgrade.

- **Alternatives:** the room reads D1 itself, which mixes concerns; a signed token in the first message, which adds key handling and expiry.
- **Consequences:** revocation must be pushed to open rooms.

## D4. Better Auth for sign-in only

**Accepted**, subject to the Phase 0 test. Memberships and invitations are our own tables.

- **Alternatives:** its organization plugin, whose invitation acceptance isn't atomic; writing everything ourselves, which is more security-critical code; a hosted provider, which adds cost and another holder of personal data.
- **Consequences:** we write invitation code but own the data most specific to Ballot. We must follow Better Auth's security releases closely.

## D5. PNMs get a separate sign-in

**Accepted.** An emailed code gives access to one registration, outside Better Auth.

- **Alternatives:** making PNMs users with no membership, which is less code but puts strangers in the same identity system as members.
- **Consequences:** a second small code-checking path to secure and test.

## D6. Pilot on `ballot.monck.dev`, then move before passkeys

**Accepted.** This replaces the earlier choice to pick a product domain before the pilot. Passkeys can't move to an unrelated domain, so they stay off until the move.

- **Alternatives:** buying a domain first, which delays the pilot; turning passkeys on now, which makes everyone set them up again later.
- **Consequences:** pilot sign-in is slightly slower. The old address must redirect after the move, so printed QR codes keep working. Everyone signs in again once. Standalone rooms open during the move lose their saved identities, so move between voting nights.

## D7. Ranked Yes share is the only rule

**Accepted.** Pass marks wait until a chapter needs them.

- **Consequences:** chapters that vote each PNM in or out can't use Ballot fully yet. Votes must stay editable all night, so a result revealed midway can later change.

## D8. Discussion before voting

**Accepted.** Showing a PNM and opening their vote become two steps in chapter sessions.

- **Consequences:** one more tap per PNM for the chair.

## D9. Confidential voting, erased at Finalize

**Accepted.** Only totals survive.

- **Alternatives:** anonymous voting, which conflicts with reconnecting and changing votes; keeping votes for audit, which is the weakest privacy.
- **Consequences:** results can't be recounted or investigated. Recovery copies last up to 30 days.

## D10. No live Yes or No for chapter hosts

**Accepted.** Totals appear at a reveal or at the end.

- **Consequences:** chairs lose a number they see today in standalone rooms.

## D11. The room delivers its own result

**Accepted.** The room saves the result locally, then writes it to D1 and retries from its alarm.

- **Alternatives:** the browser or Worker writes to D1, which loses the result if the request dies; Queues, which add a service and still need the room to keep a copy.
- **Consequences:** the alarm handles two jobs, and expiry waits for delivery.

## D12. Comments stay in D1 during voting

**Accepted.** Phones fetch them, and the room confirms they may.

- **Alternatives:** copying them into the room, which is faster but makes a second copy to moderate and erase.
- **Consequences:** if D1 is down, voting continues without comments.

## D13. A printed code for each event

**Accepted 2026-12-15,** replacing a code on a screen that changed every 30 seconds. Attendance runs on trust, so stopping people from sharing a code isn't worth a screen at every event. PNMs scan it with their own phone, and helpers have a list.

- **Alternatives:** compared in [System architecture](03-system-architecture.md).
- **Consequences:** someone could check in from a photo of the code while check-in is open. Chairs print one sheet per event.

## D14. Fixed roles

**Accepted.** Admin, chair and helper, on top of membership.

- **Consequences:** a chapter with unusual offices must fit these for now.

## D15. No national organizations or universities

**Accepted.** A chapter is the top level.

- **Consequences:** adding a parent later means one nullable column and new permissions, which is cheap. Building it now would be guesswork.

## D16. TanStack Query beside the room reducer

**Accepted.** Saved data and live data never share a store.

- **Consequences:** one new dependency, loaded only by chapter screens.

## D17. Hono and a schema validator for new routes

**Proposed.** The hand-written router stays for existing rooms.

- **Alternatives:** growing the current router, which adds no dependency but repeats guards by hand, where a missed check is a data leak.
- **Consequences:** two routing styles in one Worker.

## D18. Installable web app, no offline mode

**Accepted.**

- **Consequences:** a venue with poor signal hurts check-in and interaction logging. The spring pilot will show how much.

## D19. Bids are tracked by hand

**Accepted.** Ballot sends nothing to PNMs about bids in the MVP.

- **Consequences:** chairs do some typing. No mistaken bid can be sent by software.
