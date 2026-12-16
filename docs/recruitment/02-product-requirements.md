# 2. Product requirements

## Goal

Run one real recruitment cycle, from sign-up to accepted bids, in Ballot. Fall 2027 is the target. Spring 2027 tests registration and check-in.

The product succeeds if:

- Chairs stop keeping a separate spreadsheet of PNMs and attendance.
- A member can log an interaction in 15 seconds or less.
- Voting night keeps the secrecy and the marble reveal it has today.
- Every bid traces back to a finalized vote or a logged change.

It fails, even if everything works, if members can learn how someone voted, if comments reach PNMs or the projector, or if check-in creates a line at the door.

## People

| Person                | Needs                                                             | Uses                |
| --------------------- | ----------------------------------------------------------------- | ------------------- |
| Chapter administrator | Set up the chapter, manage members, hand over at elections        | Laptop              |
| Recruitment chair     | Run the cycle, choose interviewees, run voting night, manage bids | Laptop and phone    |
| Check-in helper       | Get PNMs through the door                                         | Phone               |
| Member                | Meet PNMs, leave comments, vote                                   | Phone               |
| PNM                   | Sign up, see events, check in                                     | Phone, no account   |
| Platform operator     | Create chapters, support them                                     | Scripts, no screens |

## Main workflows

**A PNM signs up.** They scan a QR code or open a link, fill in the form, add a photo and enter a code sent to their email. They then see the open events. They never make an account or install anything.

**A PNM checks in.** They scan the event's printed code with their phone's camera and tap **Check in**. If their phone is dead or they have no sign-in, a helper finds their name and checks them in. Someone who hasn't registered fills in the form there, even after the deadline, and is checked in by the same steps.

**A member logs an interaction.** They pick the PNM from a photo grid of people at the current event, choose **Met** or **Talked**, and may add a comment.

**A chair picks interviewees.** They sort PNMs by attendance and number of members met, read the comments, select people and invite them to an invite-only event.

**Voting night.** The chair creates a session from the cycle's PNMs and sets the class size. Members sign in and join. For each PNM the chair shows them, the room discusses, the chair opens voting, and may reveal the result. After the last PNM, the chair ends voting, resolves ties and finalizes.

**Bids.** The finalized vote fills a draft bid list. Chairs review it, make any changes with a reason, and record what happened to each bid.

## Functional requirements

### MVP: spring pilot

- **R1.** An operator can create a chapter and its first administrator with a script.
- **R2.** Chairs and helpers sign in with an emailed code. Passkeys are added with the product domain, before all members are invited.
- **R3.** A chair creates a cycle with a registration form: ordered questions, each short text, long text, or single choice, and each required or optional. Name, email and photo are built in.
- **R4.** The form has a shareable link, a QR code, an opening time and a deadline.
- **R5.** A registration counts only after the email code is accepted. Until then it is held separately and chairs don't see it. One email can register once per cycle; a second attempt opens the existing registration after a code.
- **R6.** Each question says whether members may see the answer. Contact details are never shown to members.
- **R7.** An optional accommodation question is visible to chairs only.
- **R8.** Chairs create events with a title, description, place or link, and start and end times.
- **R9.** PNMs check in with a QR code printed for each event. Helpers can check someone in or undo it, and can let in someone whose email code never arrives. Corrections are logged.
- **R10.** Chairs see live attendance and can export PNMs and attendance as CSV.
- **R11.** A chair can copy the cycle's PNMs, with photos and only the answers members may see, into a standalone room for voting night.
- **R12.** PNMs can be imported from CSV with an email column. Imported people are marked as imported until they verify that email.

### MVP: fall

- **R13.** Administrators invite members by email, deactivate them and change roles.
- **R14.** Members browse a PNM directory with photo, name and permitted answers.
- **R15.** Members record one interaction per PNM per event. Repeating it updates the first.
- **R16.** Members write comments, optionally tagged as interview notes. Authors can edit or delete their own, and see only their own outside voting.
- **R17.** Chairs see all comments with authors, and can hide one with a reason.
- **R18.** Events can be invite-only. Uninvited PNMs never see them. Invitees can accept or decline.
- **R19.** Chairs see PNMs who have met few members.
- **R20.** Chapter voting sessions follow [Voting integration](07-voting-integration.md).
- **R21.** Chairs manage bids by hand: draft, sent, accepted, declined, expired, withdrawn.
- **R22.** An accepted PNM can be invited to become a member, using their verified email.
- **R23.** Retention runs automatically on the decided schedule.
- **R24.** Sensitive actions appear in an audit log that administrators can read.
- **R25.** A chapter can set its name, logo, accent color and its word for members.

### Post-MVP

Pass-mark voting, quorum, recorded abstentions, elections inside a chapter, emailed bids with online responses, custom roles, roster import, structured interview forms, attendance requirements that are enforced, and RSVP limits.

### Future

National organizations and universities as accounts, native apps, and integrations with school systems.

### Out of scope

Dues, general chapter management, messaging between members, automated scores, and any AI recommendation about a person.

## Challenges to the original brief

- **Configurable stages** are left out. A PNM's status is enough: registered, invited to interview, voted, bid. A stage builder would be guessing at other chapters' processes.
- **Configurable eligibility rules** are left out. Chairs read attendance and decide.
- **Interaction counts** are never shown per member. A leaderboard would reward empty taps.
- **Voting outcomes on profiles** are visible to chairs only. Members see the class when it is revealed.
- **Historical context** is limited on purpose. A returning PNM's earlier attendance is visible to chairs, but old comments have been erased.

## Nonfunctional requirements

- **Speed:** the common member actions take at most three taps after opening the app.
- **Scale:** plan for 300 members, 500 PNMs and 200 check-ins in 15 minutes per chapter. A voting session keeps today's limit of 1,000 people.
- **Accessibility:** WCAG 2.2 AA, including reduced motion and a non-gesture way to vote, as today.
- **Phones:** current Safari on iOS and Chrome on Android.
- **Cost:** stay within the Workers Paid base plan for one chapter, apart from email overage.
- **Compatibility:** standalone rooms behave exactly as they do now.
