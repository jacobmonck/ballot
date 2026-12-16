# 7. Voting integration

## Approach

Chapter sessions run in the same `VotingRoom` class as standalone rooms. The room gains a `kind` column, `standalone` or `chapter`, set when it is created and never changed. Standalone behavior must not change, and the existing tests in `test/room.test.ts` and `test/elections.test.ts` must pass without edits.

What chapter rooms reuse: votes, the Yes limit, ranking, ties, revotes, reveal, class reveal, progress, reconnects, hibernation and the projector. Elections stay in standalone rooms for the MVP.

## Differences

| Topic                | Standalone room      | Chapter room                                     |
| -------------------- | -------------------- | ------------------------------------------------ |
| Object name          | Six-character code   | `session:<uuid>`                                 |
| Identity             | Sent by the browser  | Supplied by the Worker                           |
| Who may join         | Anyone with the code | Active members on the roster                     |
| PNMs                 | CSV import           | Copied from the cycle                            |
| Showing a PNM        | Also opens voting    | Starts discussion; the chair opens voting        |
| Host sees Yes and No | Live                 | After a reveal, and at the end                   |
| Class size           | Optional             | Required before voting starts                    |
| Comments             | None                 | Shown on phones                                  |
| Final result         | CSV download         | Finalize, saved in D1                            |
| Expiry               | 30 days without use  | The same, but never before results are delivered |

## Setting up

1. A chair creates a session from a cycle, choosing PNMs, their order and the class size. This makes a `draft` row in D1.
2. When the chair opens it, the Worker reads the PNMs and all active members and calls `claimChapter` on the room.
3. The room stores the PNMs, with only the answers members may see, and the roster.
4. D1 marks the session `live`. Repeating the call with the same session id changes nothing.

**The roster is the eligibility snapshot.** It is a new `roster` table of membership id and name. A `member` row is still created only when someone arrives, because `BALLOT_COUNT_SQL` counts everyone in `member`. Loading the whole roster there would make every absent member a missing ballot.

The chair can add a late member or remove someone. Each change is written to the audit log. Someone removed after voting keeps their votes in the count, as today.

## States

For each PNM, `seen` and `open` are separate:

```mermaid
stateDiagram-v2
  [*] --> Hidden
  Hidden --> Discussing: chair shows the PNM
  Discussing --> Open: chair opens voting
  Open --> Open: votes change, result may be revealed
  Open --> Closed: chair ends voting
  Closed --> Open: revote on a tie
```

A new `openVoting` message sets `open`. `vote` checks `open` instead of `seen`. A standalone `setFocus` sets both, so nothing changes there. The migration also sets `open` for every PNM already seen, or rooms in use during the deploy would refuse votes. Voting stays open on earlier PNMs, because members need to move a limited Yes.

For the whole session, where `finalized` is a new phase. Today's guards refuse changes only when the phase is `ended`, so each one must also refuse `finalized`. Otherwise `setFocus` could reopen a finalized room.

The states are:

```mermaid
stateDiagram-v2
  [*] --> setup
  setup --> live: first PNM shown
  live --> ended: End voting
  ended --> live: Start revote
  ended --> finalized: Finalize
  finalized --> [*]
```

## Comments during voting

Comments stay in D1. When a PNM comes up, each phone requests their comments. The Worker checks the membership, then asks the room whether this member is on the roster, the PNM has been shown and the session is `live`. If so, it returns the text and the interview tag, with no author, time or id that links to one.

Hidden comments are left out. Comments remain readable for earlier PNMs, because their votes can still change. Access stops when voting ends. The projector can't request them.

Reading from D1 instead of copying into the room keeps one copy to moderate and erase.

## Live totals

The host gets a new tally after every vote today (`src/worker/room.ts:530`), which can expose one person's choice. In a chapter room:

- `vote` does not send `tally`. Hosts receive the same batched progress as everyone else.
- `snapshot` leaves unrevealed tallies out of `hostOnly`.
- After a reveal, the host and projector see the frozen tally. Later changes don't update it.
- Each PNM can be revealed once per round. Today `reveal` can be repeated, and each repeat shows the newest tally, which would bring live counts back.

One gap remains. If someone changes a vote after a reveal, the final total differs from the revealed one, and a small room might guess who. The host screen should advise revealing only when the room is ready.

## Finalize

Finalize is an HTTP request by a chair with a recent sign-in. It is refused while a tie is unresolved or voting is open.

```mermaid
sequenceDiagram
  participant C as Chair
  participant W as Worker
  participant R as VotingRoom
  participant D as D1
  C->>W: Finalize
  W->>R: Ready? (voting ended, no tie)
  R-->>W: Yes
  W->>D: Mark the session finalizing
  W->>R: finalize()
  R->>R: One transaction: save outcome, delete votes, set finalized
  R->>D: One batch: insert outcomes, mark finalized
  D-->>R: Confirmed
  R->>R: Mark delivered
  R-->>W: Done, or saved and retrying
  W-->>C: Result
```

1. **In the room, in one transaction:** compute the ranking, store it in an `outcome` table, delete every `vote` row and set the phase to `finalized`. Either all of it happens or none does.
2. **To D1, in one batch:** insert one `session_outcome` row per PNM with `ON CONFLICT DO NOTHING`, then mark the session `finalized` with its ballot count.
3. **Then** the room marks the outcome delivered.

If the room refuses after D1 was marked, for example because a revote began in between, the Worker sets D1 back to `live`. The daily job treats a refusal the same way, so it never finalizes a session that isn't ready.

Once finalized, the results screen, class reveal and ballot count read from `outcome`. Today they count `vote` rows, which no longer exist by then.

The room needs a D1 binding, which it gets through the same Worker environment.

### When something goes wrong

| Problem                                          | What happens                                                                                                      |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| The chair taps twice                             | The second call finds `finalized` and returns the same outcome                                                    |
| The room is unreachable after D1 says finalizing | The chair retries, or the daily job does                                                                          |
| D1 fails                                         | The room keeps the outcome and retries from its alarm                                                             |
| A PNM was erased during the session              | Erasure is refused while a session containing them is live or finalizing, so delivery can't fail on a missing PNM |
| D1 saved it but the reply was lost               | The retry inserts nothing new and then marks it delivered                                                         |
| Alarm retries run out                            | The handler catches its own errors and sets a new alarm, so it never depends on the built-in six retries          |
| A room's outcome and D1 disagree                 | Not expected. The daily job compares counts and reports it, and changes nothing.                                  |

There is no transaction across the room and D1. The design relies on one owner at a time: the room until delivery, D1 afterwards.

### One alarm, two jobs

A Durable Object has one alarm, and today's handler always erases the room. The new handler stores an expiry time and a retry time, does whatever is due, and sets the alarm for whichever comes next. **A room with an undelivered outcome never erases itself.** This is the riskiest change in the room and needs the most tests.

The daily job looks for sessions that have been `finalizing` for over an hour and calls `finalize()` again.

### A mistake after finalizing

There is no undo, because the votes are gone. The chair can change the bid list with a reason, or run a new session with a new vote. The confirmation says this before anything is erased.

## Confidential or anonymous?

**Confidential** means Ballot knows how someone voted but doesn't tell. **Anonymous** means Ballot can't know. Ballot is confidential while a session runs, because members must be able to reconnect and change a vote.

| Who                            | During a session                             | After Finalize                                       |
| ------------------------------ | -------------------------------------------- | ---------------------------------------------------- |
| Other members                  | That someone joined, and how many have voted | Who made the class, once revealed                    |
| Chair                          | The same, plus revealed totals               | Totals                                               |
| Administrator                  | Nothing more than a member                   | Nothing more than a member                           |
| Someone with Cloudflare access | Could read individual votes                  | Could restore them for up to 30 days, then no longer |

Totals themselves can give votes away. A unanimous result reveals everyone who voted. No design avoids that short of hiding the totals.

Wording for the product: _"No one in your chapter can see how you voted. Ballot deletes the link between you and your votes when the session is finalized. Our hosting provider's recovery copies can hold it for up to 30 more days."_

If a session is never finalized, its votes are erased when the room expires, which is 30 days after last use.

## Options from the brief

| Option                  | MVP           | Notes                                                           |
| ----------------------- | ------------- | --------------------------------------------------------------- |
| Ranked Yes share        | Yes           | Today's rule                                                    |
| Ties and several rounds | Yes           | Today's revote                                                  |
| Eligibility snapshot    | Yes           | The roster                                                      |
| Result visibility       | Fixed         | Chairs see totals; members see the class                        |
| Pass mark               | Post-MVP      | Needs each vote to lock when the chair closes a PNM             |
| Recorded abstention     | Post-MVP      | Today a blank counts as no response and doesn't lower the share |
| Quorum                  | Post-MVP      | The host already sees how many are present                      |
| Reconsideration         | A new session | Avoids reopening a finalized result                             |
| Anonymous ballots       | Not planned   | Conflicts with changing votes and reconnecting                  |

Post-MVP rules would sit in a pure counting function beside `src/shared/election.ts`. Nothing generic is built now.
