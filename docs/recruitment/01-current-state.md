# 1. Current state

This describes the repository at commit `8485d3a`. It comes from reading the code; the test suite was not run for this assessment.

## Shape of the system

```
phones ─────┐                  ┌──────────────────────────────┐
host ───────┼── WebSocket ──── │ VotingRoom Durable Object    │
projector ──┘                  │ one per room, SQLite storage │
      │                        └──────────────┬───────────────┘
      └── HTTP ── Worker (router) ────────────┴── R2 (photos)
```

| Part              | Where                     | What it does                                                           |
| ----------------- | ------------------------- | ---------------------------------------------------------------------- |
| Worker            | `src/worker/index.ts`     | Matches five routes by hand, applies rate limits, forwards to the room |
| Room              | `src/worker/room.ts`      | One `VotingRoom` class holding all state, rules and WebSockets         |
| Elections         | `src/worker/positions.ts` | Positions, picks, rounds and the officer slate                         |
| Room schema       | `src/worker/schema.ts`    | Seven forward-only migrations, run when the object starts              |
| Validation        | `src/worker/validate.ts`  | Checks every client message by hand, field by field                    |
| Photos            | `src/worker/photos.ts`    | Copies Google Drive thumbnails into R2 and serves them                 |
| Protocol          | `src/shared/protocol.ts`  | Message and snapshot types shared by both sides                        |
| Counting          | `src/shared/election.ts`  | Election majority and runoff rule                                      |
| CSV               | `src/shared/csv.ts`       | Parses form exports, guesses columns, writes formula-safe CSV          |
| Client routes     | `src/client/main.tsx`     | `/`, `/r/:code`, `/host/:code`, `/p/:code` with React Router           |
| Client room state | `src/client/roomState.ts` | A pure reducer that applies server patches to a snapshot               |
| Connection        | `src/client/useRoom.ts`   | Heartbeats, backoff, reconnects, resending unconfirmed votes           |
| Pegboard          | `src/client/pegboard.ts`  | Plans each marble's path without touching the DOM                      |

`wrangler.jsonc` configures Durable Objects, R2, static assets, two rate limiters and logging. D1, Queues, Workflows, KV, Turnstile, scheduled jobs and email are **not** configured.

## Important paths

**Creating a room.** `POST /api/rooms` draws a random six-character code and a host key, then calls `claim` on the object with that name (`src/worker/index.ts:35`, `src/worker/room.ts:206`). The host key is saved in the browser.

**Joining.** Anyone may open a WebSocket to an existing room. The first message says who they are (`room.ts:340`):

- A brother sends a `memberId` made by their own browser and a typed name (`src/client/storage.ts:20`, `room.ts:450`).
- The host and the projector each send a secret key, compared in constant time.

The role is stored on the socket, so it survives hibernation.

**Voting on a PNM.** `setFocus` puts a PNM on screen and, in the same step, makes them open for votes (`room.ts:612`). `vote` checks that the PNM has been shown and that the voter has a Yes left (`room.ts:484`). Votes can be changed until the host ends voting.

**Revealing.** `reveal` freezes the tally and sends it to the host and projector, never to phones (`room.ts:631`).

**Finishing.** `endSession` closes voting and ranks PNMs by Yes share of votes cast (`room.ts:694`, `room.ts:859`). The class size sets both the cut line and each brother's number of Yes votes. A tie across the line can be broken with `startRevote`, which sets the room back to `live` (`room.ts:715`).

**Elections.** The host opens and closes rounds explicitly. A winner needs a majority of ballots, and the last-place candidate drops out of each runoff.

**Expiry.** Each join or host action sets one alarm 30 days ahead (`room.ts:335`). When it fires, the room deletes its photos and all its storage (`room.ts:224`).

## What is enforced today

- Tallies go only to hosts through `sendToHosts` (`room.ts:966`), with tests in the `privacy` section of `test/room.test.ts`.
- PNMs not yet shown stay off phones and the projector.
- A voter has one vote per PNM, enforced by a primary key, and one Yes limit, enforced inside the single-threaded object.
- Removing someone keeps their votes, so the host can't learn them from a changed total.
- Only Google Drive thumbnail addresses are ever fetched by the server.
- Room creation, room access and socket messages are rate limited.

## Testing and deployment

Tests run inside the Workers runtime with Vitest (`vitest.config.ts`) and cover rooms, elections, client state, CSV and the pegboard. There are no browser tests. `scripts/simulate.mjs` fills a room with fake voters.

Pull requests run format, lint, type, test and build checks. Pushing to `master` runs the same checks and deploys straight to production. There is no staging environment.

The repository has no `CLAUDE.md` or `AGENTS.md`. Design documents live in `docs/superpowers/specs` and plans in `docs/superpowers/plans`.

## What can be reused

| Reuse unchanged                            | Extend                                          | Build new                                  |
| ------------------------------------------ | ----------------------------------------------- | ------------------------------------------ |
| Pegboard, marbles, sound, projector scenes | `VotingRoom`: trusted identity, discussion step | Accounts, chapters, memberships            |
| Flick-to-vote and the ballot screen        | Room schema and messages                        | Cycles, PNM records, registration          |
| Reconnect and resend logic                 | Alarm handling                                  | Events, attendance, interactions, comments |
| Ranking, ties and revotes                  | Photo storage and serving                       | Finalize and delivery to D1                |
| Elections in standalone rooms              | Test helpers and the simulator                  | Bids, audit log, retention, email          |
| CSV parsing and export                     | Deploy workflow                                 | Staging                                    |

## Limits that matter for this expansion

1. **Votes are confidential, not anonymous.** `vote` and `pick` rows hold `member_id` and `updated_at`, and `member` holds the name. Anyone with storage access can join them.
2. **A host can sometimes infer a vote.** The host gets a new tally immediately after each vote (`room.ts:530`), while progress is batched for 200 ms. Watching one person tap in a small room can reveal their choice.
3. **One person can vote many times.** A new name makes a new `memberId`. The only defence is the host closing the room to new names.
4. **There is no discussion state.** Showing a PNM opens voting.
5. **"Ended" is not final.** A revote reopens the room, so it can't be the trigger for saving a permanent result.
6. **The only alarm erases the room.** Any retry needs the same alarm.
7. **Photos are protected only by an unguessable address.** `GET /photos/:code/:id` checks no identity.
8. **WebSocket upgrades don't check `Origin`.** This is safe without cookies and unsafe with them.
9. **Ballot totals count people who joined** (`BALLOT_COUNT_SQL`, `room.ts:61`). Loading a whole roster into `member` would count absent people.
10. **`public/_headers` blocks camera access,** so an in-app QR scanner would need a policy change.

None of these calls for a rewrite. Items 1 to 6 are handled in [Voting integration](07-voting-integration.md), and 7 to 10 in the architecture and security documents.
