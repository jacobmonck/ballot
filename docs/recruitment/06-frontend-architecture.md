# 6. Frontend architecture

## Approach

Keep the current Vite and React app, its styles, its motion and its lazy loading. Add chapter screens beside the room screens, so a phone joining a standalone room still downloads only the ballot.

- **React Router:** already used. Extend it with nested layouts.
- **TanStack Query:** add it for data that lives in D1. Directories, profiles and events need caching, refetching and shared loading states, which the app has no answer for today.
- **No other state library.** The room reducer already handles live state.
- **Components:** reuse `Sheet`, `PnmCard`, `PnmPhoto`, `ProgressBar`, `Status` and the existing CSS classes.

## Where each kind of state lives

| State                       | Lives in                                             |
| --------------------------- | ---------------------------------------------------- |
| Saved chapter data          | TanStack Query                                       |
| Live voting state           | `roomState.ts` through `useRoom`                     |
| Who is signed in            | One query for the current user and their memberships |
| Forms, open sheets, filters | Component state; filters also go in the URL          |

Voting state is never copied into the query cache. When a session is finalized, the client simply refetches the outcome.

## Routes

| Route                                 | For            | Screen                                       |
| ------------------------------------- | -------------- | -------------------------------------------- |
| `/`                                   | Everyone       | Join a room; **Sign in** link added          |
| `/r/:code`, `/host/:code`, `/p/:code` | Standalone     | Unchanged                                    |
| `/sign-in`, `/invite`                 | Members        | Sign in, accept an invitation                |
| `/apply/:token`                       | PNMs           | Registration form                            |
| `/me/:cycleId`                        | PNMs           | Their registration and events                |
| `/e/:eventId`                         | PNMs           | Check in from the door code                  |
| `/c/:slug`                            | Members        | Home: current event, what needs doing        |
| `/c/:slug/pnms`, `/pnms/:id`          | Members        | Directory and profile                        |
| `/c/:slug/events`, `/events/:id`      | Members        | Events and attendance                        |
| `/c/:slug/events/:id/door`            | Helpers        | Full-screen rotating code                    |
| `/c/:slug/sessions/:id`               | Members        | The ballot                                   |
| `/c/:slug/sessions/:id/host`          | Chairs         | Deliberation control                         |
| `/session/:id/projector`              | Projector      | Projector view, with its key in the fragment |
| `/c/:slug/bids`                       | Chairs         | Bid list                                     |
| `/c/:slug/settings/…`                 | Chairs, admins | Cycle, form, members, branding, audit log    |

Hiding a screen is a convenience. The server decides every permission.

## Layouts

- **Member, phone first:** bottom tabs for Home, PNMs and Events. A **Vote** tab appears while a session is live.
- **Chair, laptop first:** a sidebar with tables and bulk actions. It collapses to the member layout on a phone.
- **PNM:** one column, no navigation, with the chapter's name and logo.

## Workflows

**Logging an interaction: three taps.**

```
Home at an event           Tap a face              Done
┌──────────────────┐      ┌──────────────────┐    ┌──────────────────┐
│ Rush Night 2     │      │ (photo) Marcus R │    │ Saved: Talked    │
│ [search]         │      │                  │    │ with Marcus      │
│ (o) (o) (o) (o)  │  →   │ [ Met ] [Talked] │ →  │ [Add a comment]  │
│ (o) (o) (o) (o)  │      │                  │    │ [Undo]           │
└──────────────────┘      └──────────────────┘    └──────────────────┘
```

The grid shows PNMs checked in to the current event, most recent first. Choosing **Met** or **Talked** saves at once, and a comment is optional afterwards. A PNM the member has already logged is marked, and tapping again edits that record.

**Voting night on a phone.**

```
Discussing               Voting open              Cast
┌──────────────────┐    ┌──────────────────┐    ┌──────────────────┐
│ PNM 4 of 22      │    │ PNM 4 of 22      │    │ PNM 4 of 22      │
│ (photo) Marcus   │    │ (photo) Marcus   │    │ (photo) Marcus   │
│ Answers          │    │ Answers          │    │ Answers          │
│ 6 comments       │    │ 6 comments       │    │ 6 comments       │
│ Voting opens soon│    │ [ Yes ]  [ No ]  │    │ Your Yes is in   │
└──────────────────┘    └──────────────────┘    └──────────────────┘
```

This is today's `Brother` screen with two additions: a comments section in the card, and a waiting state in place of the buttons.

**Deliberation control.** Today's host panel with one more button. For each PNM the main action moves through **Open voting**, **Reveal votes** and **Next**. The table shows how many have voted, with Yes and No columns filled in only after a reveal or at the end. After **End voting**, results gain a **Finalize** button that explains what it erases.

**Projector.** Unchanged scenes, plus a discussion scene with photo and name. It never receives form answers or comments. Today's projector does receive answers in its messages without showing them, so chapter rooms must strip them.

**Registration.** One page with large fields and a progress note. The photo step opens the phone's camera or library. A draft is kept in the tab, so a refresh loses nothing.

## Installable app

**Recommended:** a web manifest and icons, so members can add Ballot to their home screen. No offline mode: cached PNM data would stay on lost phones, and an offline vote would mislead. No push notifications in the MVP. A native app isn't justified until members ask for something the web can't do.

## Accessibility

- Every gesture has a button. This is already true for voting.
- Yes and No never rely on color alone.
- Form errors are announced and linked to their field.
- Photos have the PNM's name as alternative text.
- Branding accents are checked for contrast, with a fallback to the default color.
- The door screen also shows a short address, for people who can't scan.
