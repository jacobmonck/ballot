# 4. Database design

One D1 database holds every chapter. All of this is **proposed** unless the [README](README.md) lists it as decided.

## Rules for every table

- Ids are random UUIDs stored as text. Times are milliseconds since 1970, as in the room schema.
- Every chapter-owned table has `chapter_id` and `UNIQUE (chapter_id, id)`.
- Links between chapter-owned rows use both columns: `FOREIGN KEY (chapter_id, pnm_id) REFERENCES pnm (chapter_id, id)`. A row can't point into another chapter, even through a bug.
- Rows that join a PNM to an event, session or bid also carry `cycle_id`, and their keys include it. `pnm`, `event` and `voting_session` each have `UNIQUE (chapter_id, cycle_id, id)` for this. A PNM can't be checked in to another cycle's event.
- Status columns have `CHECK` constraints.
- D1 always enforces foreign keys, so retention deletes children before parents.
- D1 allows 100 bound values per query. Imports are split to fit.

## Relationships

```mermaid
erDiagram
  USER ||--o{ MEMBERSHIP : has
  CHAPTER ||--o{ MEMBERSHIP : has
  MEMBERSHIP ||--o{ MEMBERSHIP_ROLE : holds
  CHAPTER ||--o{ INVITATION : sends
  CHAPTER ||--o{ CYCLE : runs
  CYCLE ||--o{ REGISTRATION_FORM : versions
  CHAPTER ||--o{ PERSON : knows
  PERSON ||--o{ PNM : "takes part as"
  CYCLE ||--o{ PNM : includes
  CYCLE ||--o{ EVENT : schedules
  EVENT ||--o{ EVENT_INVITE : limits
  EVENT ||--o{ ATTENDANCE : records
  PNM ||--o{ ATTENDANCE : has
  PNM ||--o{ INTERACTION : has
  PNM ||--o{ COMMENT : has
  CYCLE ||--o{ VOTING_SESSION : holds
  VOTING_SESSION ||--o{ SESSION_OUTCOME : produces
  PNM ||--o| BID : receives
  BID ||--o{ BID_CHANGE : logs
```

## Accounts

Better Auth owns `user`, `session`, `account`, `verification`, `passkey` and `rateLimit`. Our code reads them but changes them only through Better Auth.

| Table             | Main columns                                                                                          | Constraints                                            |
| ----------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `chapter`         | `id`, `slug`, `name`, `member_word`, `time_zone`, `logo_photo_id`, `accent`, `created_at`             | `slug` unique                                          |
| `membership`      | `id`, `chapter_id`, `user_id`, `display_name`, `status` (active, inactive), `created_at`, `ended_at`  | Unique `(chapter_id, user_id)`                         |
| `membership_role` | `chapter_id`, `membership_id`, `role` (admin, chair, helper)                                          | Primary key on all three                               |
| `invitation`      | `id`, `chapter_id`, `email`, `roles`, `token_hash`, `status`, `invited_by`, `expires_at`, `person_id` | `token_hash` unique; one pending per chapter and email |
| `audit_log`       | `id`, `chapter_id`, `actor_membership_id`, `action`, `target_type`, `target_id`, `detail`, `at`       | Only ever inserted                                     |

Everyone with an active membership is a member, so "member" isn't stored as a role. People who leave become inactive rather than being deleted, which keeps audit entries and authorship meaningful.

The audit log stores ids, not names, emails, comment text or vote counts.

## Recruitment

| Table                  | Main columns                                                                                                                                                         | Constraints                                                             |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `cycle`                | `id`, `chapter_id`, `name`, `status` (draft, open, closed), `apply_token`, `opens_at`, `deadline_at`, `closed_at`, `comments_erased_at`, `profiles_erased_at`        | `apply_token` unique                                                    |
| `registration_form`    | `id`, `chapter_id`, `cycle_id`, `version`, `questions` (JSON), `created_at`                                                                                          | Unique `(cycle_id, version)`                                            |
| `person`               | `id`, `chapter_id`, `email`, `email_verified_at`, `user_id`, `created_at`                                                                                            | Unique `(chapter_id, email)`                                            |
| `pnm` | `id`, `chapter_id`, `cycle_id`, `person_id`, `name`, `preferred_name`, `photo_id`, `form_version`, `answers` (JSON), `source`, `status`, `unconfirmed`, `created_at` | Unique `(cycle_id, person_id)` |
| `photo`                | `id`, `chapter_id`, `r2_key`, `content_type`, `bytes`, `created_at`                                                                                                  | `r2_key` unique                                                         |
| `pending_registration` | `id`, `chapter_id`, `cycle_id`, `event_id`, `email`, `name`, `preferred_name`, `answers` (JSON), `form_version`, `photo_id`, `created_at` | Several may exist per email; only the one whose code is entered is used |
| `pnm_code`             | `id`, `chapter_id`, `cycle_id`, `email`, `pending_id`, `code_hash`, `attempts`, `expires_at`                                                                         |                                                                         |
| `room_copy` | `room_code`, `chapter_id`, `cycle_id`, `created_by`, `created_at`, `loaded_at` | `room_code` is the primary key |
| `room_copy_pnm` | `room_code`, `pnm_id`, `room_pnm_id` | Primary key `(room_code, pnm_id)`; deleted with the room, and blocks erasing the PNM until then |
| `email_count`          | `chapter_id`, `day`, `sent`                                                                                                                                          | Primary key `(chapter_id, day)`; enforces the daily cap                 |
| `pnm_session`          | `token_hash`, `chapter_id`, `pnm_id`, `expires_at`                                                                                                                   | `token_hash` is the primary key                                         |
| `event` | `id`, `chapter_id`, `cycle_id`, `token`, `title`, `description`, `place`, `starts_at`, `ends_at`, `created_at`. Phase 2 adds `access` (open, invite) | `token` unique |
| `event_invite`         | `chapter_id`, `cycle_id`, `event_id`, `pnm_id`, `response` (none, accepted, declined), `invited_by`, `at`                                                            | Primary key `(event_id, pnm_id)`                                        |
| `attendance`           | `chapter_id`, `cycle_id`, `event_id`, `pnm_id`, `method` (code, helper), `recorded_by`, `at`                                                                         | Primary key `(event_id, pnm_id)`                                        |
| `interaction`          | `id`, `chapter_id`, `pnm_id`, `membership_id`, `event_id`, `kind` (met, talked), `at`                                                                                | Two unique indexes, described below                                     |
| `comment`              | `id`, `chapter_id`, `pnm_id`, `membership_id`, `event_id`, `kind` (general, interview), `body`, `created_at`, `edited_at`, `hidden_at`, `hidden_by`, `hidden_reason` |                                                                         |

Notes:

- **Person and PNM are separate.** `person` is an email address known to one chapter. `pnm` is that person in one cycle, with the name, photo and answers they gave then. Two chapters never share a `person`.
- **Pending registrations are separate.** A submission becomes a `pnm` only when its code is accepted. A stranger can't occupy someone else's place or change their details, and a returning person is never treated as verified too early.
- **Emails** are trimmed and lowercased before storing. Dots and plus-tags are kept, since removing them can merge two real people.
- **Answers** sit in one JSON column because they are always read together and never queried by question. `form_version` says which questions they answer.
- **Unconfirmed** PNMs were imported, or let in by a helper, and haven't confirmed their email. Until they do, that email can't be used to sign in as someone a helper let in, since it may be mistyped. Confirming a new submission replaces their details.
- **Copied rooms** are recorded before they are filled. `loaded_at` is empty until then, and erasing a PNM waits for it.
- **PNM status** is registered, invited, withdrawn or removed. Vote and bid results are read from their own tables and not repeated here.
- **Interactions** may happen outside an event. SQLite treats nulls as distinct, so this needs two partial unique indexes: `(pnm_id, membership_id, event_id) WHERE event_id IS NOT NULL` and `(pnm_id, membership_id) WHERE event_id IS NULL`.

## Voting results and bids

| Table             | Main columns                                                                                                                                                             | Constraints                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| `voting_session`  | `id`, `chapter_id`, `cycle_id`, `name`, `status` (draft, live, finalizing, finalized, cancelled), `class_size`, `ballots`, `created_by`, `finalizing_at`, `finalized_at` |                                    |
| `session_outcome` | `chapter_id`, `cycle_id`, `session_id`, `pnm_id`, `rank`, `yes`, `no`, `no_response`, `revotes` (JSON totals), `made_class`                                              | Primary key `(session_id, pnm_id)` |
| `bid`             | `id`, `chapter_id`, `cycle_id`, `pnm_id`, `session_id`, `status` (draft, sent, accepted, declined, expired, withdrawn), `respond_by`, `updated_at`                       | Unique `(cycle_id, pnm_id)`        |
| `bid_change`      | `id`, `chapter_id`, `bid_id`, `from_status`, `to_status`, `reason`, `membership_id`, `at`                                                                                |                                    |

No table can hold an individual vote. That is deliberate: it can't be added by accident.

## Indexes

Beyond the unique ones above:

- `membership (user_id)` for "my chapters"
- `pnm (chapter_id, cycle_id, name)` for the directory
- `event (chapter_id, cycle_id, starts_at)`
- `attendance (pnm_id)`, `interaction (pnm_id)`, `comment (pnm_id, created_at)`
- `audit_log (chapter_id, at)`
- `voting_session (status)` for the daily job

## Writes that must be safe to repeat

D1's `batch()` runs statements as one transaction, but an `UPDATE` that matches no rows does not cancel the rest. Conditions therefore belong inside the writing statement.

- **Accepting an invitation:** insert the membership with `INSERT … SELECT … FROM invitation WHERE token_hash = ? AND status = 'pending' AND expires_at > ? AND email = ?`, then mark the invitation accepted under the same conditions, in one batch. The unique index stops a second membership.
- **Returning members:** accepting an invitation reactivates an existing inactive membership instead of inserting a second one.
- **Removing an administrator:** the `DELETE` or deactivation includes a condition that another active administrator exists. If no row changes, the request is refused.
- **Checking in:** `INSERT … ON CONFLICT DO NOTHING`.
- **Checking a PNM code:** increase `attempts` in one `UPDATE … WHERE attempts < 5 RETURNING code_hash`, then compare. Parallel guesses can't exceed the limit.
- **Delivering results:** described in [Voting integration](07-voting-integration.md).

## Retention

The daily job works in small batches and can be rerun safely.

| What                                       | Erased                                                      |
| ------------------------------------------ | ----------------------------------------------------------- |
| Pending registrations and their photos     | After 7 days (**proposed**). Imported PNMs are not pending. |
| PNM codes and sign-ins                     | When they expire                                            |
| Comments                                   | 30 days after the cycle closes                              |
| Interactions                               | With comments (**proposed**)                                |
| Answers, photo, attendance, name and email | One year after the cycle closes                             |
| Outcomes and bids tied to a PNM            | With the profile                                            |
| Audit log                                  | Two years (**proposed**)                                    |

A `person` is deleted when they have no `pnm` rows left and no linked account.

Before erasing profiles, the job writes one `cycle_stats` row of counts: registered, attended, interviewed, voted on, bids sent, accepted and declined. It holds no names and no breakdown by answer, since small groups could identify someone.

## Migrations

- D1 migrations are SQL files in `migrations/`, applied by Wrangler and never edited after release. This matches the rule in `src/worker/schema.ts`.
- Better Auth can generate its own SQL. Phase 0 tests whether that output can be committed as a normal migration.
- Room migrations stay in `src/worker/schema.ts`, starting from version 8.
- No existing data moves. Standalone rooms are never imported into D1.
