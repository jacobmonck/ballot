# 5. Authentication and authorization

## Four kinds of visitor

| Visitor                 | Proves who they are with                 | Can reach                         |
| ----------------------- | ---------------------------------------- | --------------------------------- |
| Member                  | A Better Auth sign-in, then a membership | Their chapters, by role           |
| PNM                     | An emailed code, giving a PNM sign-in    | Their own registration and events |
| Chapter projector       | A key in the link, swapped for a cookie  | One session's projector view      |
| Standalone room visitor | Room code, host key or projector key     | That room only, exactly as today  |

## Better Auth

Documentation, source and open issues were read on 2026-12-15. Nothing was run, so Phase 0 starts with a deployed test.

| Question                         | Finding                                                                                                                           |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Does it take a D1 binding?       | Yes, directly, since 1.5.0                                                                                                        |
| Are its D1 writes transactional? | No. Steps run one after another and can stop partway.                                                                             |
| Can a passkey be the first step? | Yes, with `requireSession: false`                                                                                                 |
| Does it need `nodejs_compat`?    | Yes. Cloudflare turns it on by default from compatibility date 2026-08-04, and this project uses 2026-11-05.                      |
| Is it healthy on Workers?        | [An open issue](https://github.com/better-auth/better-auth/issues/10315) reports hanging requests                                 |
| Do its invitations fit?          | Not quite. [Acceptance is not atomic](https://github.com/better-auth/better-auth/issues/12901), and there are no shareable links. |

**Decision:** use Better Auth for users, sign-ins, passkeys and email codes. Keep chapters, memberships, roles and invitations in our own tables. No separate auth server.

Required settings:

- Version 1.7.30 or later. Several security fixes landed in 1.7.16, so upgrades must be prompt.
- Cookie cache **off**, so a revoked sign-in stops working on the next request.
- Email codes stored hashed. The default is plain text.
- Passkeys with user verification and resident keys required, and explicit `rpID` and `origin`.
- Rate limits stored in the database and keyed on `CF-Connecting-IP`. The default memory store isn't shared between Worker instances.
- No open sign-up. An account is created only while accepting a valid invitation.

If the Phase 0 test fails, the fallback is a small sign-in module of our own: emailed codes, a sign-in table and the SimpleWebAuthn library. Our tables don't change, because they only refer to a user id.

## Account lifecycle

**Pilot.** Until the product domain is in place, everyone signs in with emailed codes and passkeys stay off. The passkey steps below apply after that.

**Joining.** An administrator enters an email and roles. The invitation link carries a random secret in its fragment, and only its hash is stored. The person verifies that same email with a code, is offered a passkey, and becomes a member. Invitations last seven days (**proposed**).

**During the spring pilot.** There is no member screen yet. The operator script issues the same invitations, with roles, for chairs and helpers. Accepting an invitation is built in Phase 1; the screen for sending them comes in Phase 2.

**At the door on voting night.** The chair adds a name and email. Ballot emails a code, and the person signs in at the normal sign-in page. The membership is ready as soon as the code is accepted, with no link to find. The chair then adds them to the running session's roster.

**Signing in.** The browser offers a passkey first. "Email me a code" is always visible beneath it.

**Recovery.** A member who loses their passkey signs in by email and adds a new one. Control of the mailbox is therefore enough to recover an account, and the product should say so. Adding or removing a passkey sends an email notice. If someone loses their mailbox too, an administrator deactivates the old membership and invites the new address.

**Leaving.** Deactivating a membership takes effect on the next request and closes that person's open voting sockets. Their account and other chapters are untouched.

**Handover.** Administrators assign the new officers' roles and remove their own. The last administrator can't be removed, which is enforced inside the writing statement.

**PNM to member.** When a bid is accepted, a chair can send an invitation to the PNM's verified email. Accepting it links the account to the `person` row. The new member never gets access to comments about themselves, or to their own vote totals.

## PNM sign-in

A PNM enters their email and then a six-digit code. Codes last 10 minutes, allow five attempts and are stored hashed. Success sets a secure, HTTP-only cookie that works for one PNM record until the cycle closes.

This is separate from Better Auth so a PNM never appears as a user, and so no PNM cookie can pass a member check by mistake.

Asking for a code always gives the same answer, whether or not the email is registered.

## Roles

| Action                                        | Member | Helper | Chair | Admin |
| --------------------------------------------- | :----: | :----: | :---: | :---: |
| See the directory and permitted answers       |  Yes   |  Yes   |  Yes  |  Yes  |
| Log interactions, write and edit own comments |  Yes   |  Yes   |  Yes  |  Yes  |
| Vote, if on the session roster                |  Yes   |  Yes   |  Yes  |  Yes  |
| Check PNMs in and correct attendance          |        |  Yes   |  Yes  |       |
| See contact details                           |        |        |  Yes  |  Yes  |
| See accommodation requests                    |        |        |  Yes  |       |
| See all comments with authors                 |        |        |  Yes  |       |
| Manage cycles, events and invites             |        |        |  Yes  |       |
| Run and finalize sessions, manage bids        |        |        |  Yes  |       |
| Export recruitment data                       |        |        |  Yes  |       |
| Manage members, roles and chapter settings    |        |        |       |  Yes  |
| Read the audit log                            |        |        |       |  Yes  |

One person can hold several roles. Administrators don't see comments unless they are also chairs, and giving themselves that role is logged. An administrator who also runs recruitment holds both roles. Roles are fixed for the MVP, but every check goes through one `can(membership, action)` function so that custom roles can come later.

**Platform operators** create chapters with a script. There is no operator screen and no way to act as another user. Someone with Cloudflare account access can still read the database; [Security and privacy](08-security-and-privacy.md) says so plainly.

## Sensitive actions

Finalizing, exporting, changing roles and cancelling a session need a sign-in from the last 15 minutes (**proposed**). Better Auth measures freshness from when the sign-in was created, so this means signing in again, which takes a few seconds with a passkey.

These actions are HTTP requests, not socket messages, so the check uses the current sign-in. A chair who signs in again keeps their open voting socket.

## Voting sockets

```mermaid
sequenceDiagram
  participant B as Member's phone
  participant W as Worker
  participant D as D1
  participant R as VotingRoom
  B->>W: Upgrade /api/chapters/:c/sessions/:s/ws with cookie
  W->>W: Check Origin
  W->>D: Load sign-in, membership, session
  W->>W: Remove identity headers sent by the client
  W->>R: Forward with membership id, name and role
  R->>R: Check roster, attach identity to the socket
  R-->>B: Snapshot
```

- The room is named `session:<uuid>`. Public room routes accept only six-character codes, so they can't reach it.
- A chapter room ignores the `join` message. A standalone room accepts no trusted identity.
- Identity is stored on the socket, as today, and survives hibernation.
- Every reconnect repeats the whole check.
- A chair connects as host only if they have the chair role. They vote from their own phone, as hosts do today.
- Open sockets don't notice a revoked sign-in. Deactivating a membership or signing out everywhere therefore also calls the room to close that person's sockets. If the call fails, the request reports it so the administrator can retry.

## Protection against cross-site requests

Cookies are `Secure`, `HttpOnly` and `SameSite=Lax`. Every changing request and every socket upgrade also needs an `Origin` that exactly matches the site.
