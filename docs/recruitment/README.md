# Recruitment platform: planning documents

Ballot today is a voting room that lasts one night. These documents plan its growth into the record of a chapter's whole recruitment cycle: registration, events, interactions, feedback, deliberation, voting and bids.

**Status:** written 2026-12-15. Foundations and Phase 1 are built, following the [registration design](../superpowers/specs/2026-12-15-registration-design.md) and the [events design](../superpowers/specs/2026-12-15-events-check-in-design.md). They haven't been deployed, so Phase 0's checks on real Cloudflare and real phones are still to do. The 30-person rehearsal is also still to do. Each roadmap phase gets its own design and plan in `docs/superpowers/` before any code.

## Documents

1. [Current state](01-current-state.md)
2. [Product requirements](02-product-requirements.md)
3. [System architecture](03-system-architecture.md)
4. [Database design](04-database-design.md)
5. [Authentication and authorization](05-auth-and-authorization.md)
6. [Frontend architecture](06-frontend-architecture.md)
7. [Voting integration](07-voting-integration.md)
8. [Security and privacy](08-security-and-privacy.md)
9. [Roadmap](09-roadmap.md)
10. [Decision records](10-decisions.md)
11. [Testing strategy](11-testing-strategy.md)
12. [Open questions and risks](12-open-questions.md)

## What has been decided

Jacob made these decisions on 2026-12-15:

- The full lifecycle runs in Fall 2027. Spring 2027 pilots registration and check-in only.
- PNMs are ranked by Yes share, as today. Votes stay editable until the night ends.
- The links between votes and voters are erased when a session is finalized. Only totals are kept.
- Brothers see comments about a PNM only during voting, without author names. Chairs see every comment, with its author, throughout rush.
- Events can be invite-only. Interview notes are ordinary comments tagged as interview notes.
- Every voter in a chapter session needs an account. A chair can add someone at the door, and they sign in with an emailed code.
- Chairs can change the bid list after the vote, with a logged reason.
- Comments are erased 30 days after a cycle closes. Profile, photo and attendance are erased after a year.
- The pilot runs on `ballot.monck.dev` with emailed codes only. Ballot moves to a product domain before the Fall 2027 launch, and passkeys are added then, because they are tied to the domain.

Anything marked **Proposed** is a recommendation that Jacob has not explicitly confirmed.

## Words used here

- **Chapter:** one organization using Ballot, and the unit of data isolation.
- **Member:** someone who belongs to a chapter. The current app says "brother"; chapters will be able to choose their own word.
- **PNM:** a potential new member taking part in one cycle.
- **Chair:** a member with the recruitment chair role.
- **Cycle:** one recruitment season, such as Fall 2027.
- **Session:** one chapter voting night. Sign-in sessions are always called sign-in sessions.
- **Standalone room:** today's room with a code and no accounts.
- **Finalize:** the chair's explicit step that makes a session's result permanent and erases who voted for whom.
