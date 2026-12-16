# 8. Security and privacy

## What needs protecting

In order of harm if exposed: how people voted, comments about PNMs, accommodation requests, contact details and photos, the fact that someone rushed and wasn't chosen, and the chapter's membership.

## Who might cause harm

- A curious member looking for votes, authors or comments they shouldn't see.
- A chair or administrator using access for something other than recruitment.
- A former officer whose access was never removed.
- A PNM trying to read about themselves or others.
- A rival chapter, or another tenant.
- An outsider abusing public forms or email codes.
- Someone with access to the Cloudflare account.

## Threats and responses

| Threat                                   | Response                                                                                                                                    | What remains                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| One chapter reads another's data         | Chapter taken from the route and checked against membership; scoped data functions; composite foreign keys; isolation tests for every route | A route that skips the guard; the test lists all routes to catch it |
| Someone votes twice                      | One account per member, one roster entry, a database key per vote                                                                           | A person invited under two emails                                   |
| The chair infers a vote from live counts | No live Yes or No in chapter rooms                                                                                                          | Unanimous results; changes after a reveal                           |
| Votes leak through logs or support tools | Votes never leave the room, are never logged and have no D1 table                                                                           | Cloudflare account access                                           |
| A comment's author is exposed            | Author, time and ids left out of responses to members                                                                                       | Writing style                                                       |
| Comments reach a PNM                     | PNM sign-ins use a different cookie and different routes                                                                                    | Screenshots by members                                              |
| Guessing emailed codes                   | Five attempts counted atomically, short life, rate limits                                                                                   |                                                                     |
| Registration spam and email cost         | Turnstile, limits per address and per email, a daily cap per chapter                                                                        | Determined attackers behind many addresses                          |
| Learning who is registered               | The same response for known and unknown emails                                                                                              |                                                                     |
| A stolen invitation                      | Single use, expiring, hashed, and tied to a verified email                                                                                  | A compromised mailbox                                               |
| A malicious site using someone's cookies | `SameSite=Lax`, exact `Origin` checks, including sockets                                                                                    |                                                                     |
| A removed member stays connected         | The room closes their sockets                                                                                                               | A short delay if that call must be retried                          |
| A photo address is shared                | A membership check on every chapter photo, with no caching on disk                                                                          | Standalone photos keep today's unguessable addresses                |
| A harmful upload                         | Re-encoded in the browser, type and size checked, served with `nosniff`                                                                     |                                                                     |
| An officer exports everything and leaves | Chairs only, recent sign-in, logged                                                                                                         | The file itself is out of our control                               |
| A library vulnerability                  | `bun audit` already runs in CI, with prompt Better Auth updates                                                                             |                                                                     |

## Assumptions that stop being safe

| Safe in a temporary room                      | Unsafe in a permanent organization | Change                             |
| --------------------------------------------- | ---------------------------------- | ---------------------------------- |
| A code read off a projector is enough to join | Codes spread and outlive the night | Sign-in and roster                 |
| Names are whatever people type                | Votes now tie to real identities   | Erase links at Finalize            |
| Everything is gone in 30 days                 | Data builds up for years           | Scheduled retention                |
| No cookies, so `Origin` doesn't matter        | Cookies exist                      | Check `Origin`                     |
| One host key controls everything              | Officers change every term         | Roles, revocation and an audit log |
| A deploy can be rolled back freely            | The database doesn't roll back     | Additive migrations and staging    |

Adding cookies also puts standalone pages on the same site as signed-in pages. Those pages already show host-supplied text only through React, which escapes it, and the content policy blocks inline scripts. Both must stay true.

## Privacy rules

**Collect little.** The form editor warns against questions about health, religion, ethnicity, sexuality, immigration status, social security numbers and grades that aren't needed. The accommodation question asks what would help, not why.

**Tell people.** The registration page says what is collected, who sees it, that members may write comments, and when it is erased. The chapter's name and a contact appear on it.

**Separate identity from opinion.** A returning PNM is recognized for a year. Opinions from an earlier cycle are gone.

**Let people leave.** A PNM can withdraw from their own page. They can also ask a chair to erase them, which removes the profile, photo, attendance, comments and interactions at once, and their entry in any copied standalone room. During a live session, erasure waits until it is finalized. Finalized totals for that PNM are removed too, and the cycle's anonymous counts stay.

**Keep statistics safe.** Only whole-cycle counts survive.

**Allow for shared Wi-Fi.** Hundreds of people at an event can share one address. Limits on registration and codes therefore work mainly by email and chapter. Address limits are set well above a full venue, and Turnstile handles the rest.

## Erasure and backups

| Store        | Recovery window          | Meaning                                                      |
| ------------ | ------------------------ | ------------------------------------------------------------ |
| D1           | 30 days on the paid plan | Erased rows can be restored for up to 30 days                |
| Room storage | 30 days                  | The same applies to votes                                    |
| R2           | None planned             | A deleted photo is gone; a mistaken deletion can't be undone |
| CSV exports  | Outside our control      | The export screen says so                                    |

After any D1 restore, run the retention job before reopening the app, or erased data comes back.

Rehearse a restore in staging before Fall 2027. Restoring D1 affects every chapter at once, so it is for disasters and not for one chapter's mistake.

## Browser policy changes

`public/_headers` needs Turnstile's script and frame origins. `img-src` needs `blob:` if the photo preview uses object URLs. Use one policy for the whole site: a page opened by in-app navigation keeps the policy of the first page loaded, so per-page rules would not apply reliably. Phase 1 checks this in a browser. Camera access stays blocked, because check-in uses the phone's own camera app. `img-src` must keep allowing any HTTPS site while standalone imports need it.

## Audit log

Logged: sign-in method changes, invitations, role changes, deactivation, exports, attendance corrections, hiding a comment, roster changes during a session, opening, finalizing or cancelling a session, bid changes, and erasure requests.

Never logged: votes, comment text, form answers, codes, email addresses or Yes and No counts.

## Unresolved

- **Trust in the operator.** Jacob, or anyone with the Cloudflare account, can read everything. Limit that access to few people with strong two-factor sign-in, and say so in the privacy notice.
- **Rules outside Ballot.** Universities, national organizations and state privacy law may have requirements about recruitment records. This needs someone qualified before Fall 2027. Nothing here is legal advice.
- **Age.** Some PNMs may be 17. Ballot doesn't ask for age. The notice should be reviewed with that in mind.
- **Legal requests.** Comments may be demanded in a dispute. Short retention reduces what exists, but a chapter may be required to keep records once a dispute starts, and Ballot has no way to pause erasure yet.
