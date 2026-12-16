# Foundations and PNM registration: implementation plan

**Goal:** Chairs sign in, build a form and share it; PNMs register with a verified email.

**Architecture:** A Hono app in the existing Worker serves the new `/api` routes. D1 holds the data. Room routes and `VotingRoom` don't change.

**Spec:** [registration design](../specs/2026-12-15-registration-design.md). Jacob asked for it to be built straight away, so this plan was not reviewed separately.

## Constraints

- Existing tests pass unedited.
- Codes: six digits, 10 minutes, five attempts, HMAC at rest, resend after 60 seconds, five a day per email.
- Photos: JPEG, PNG or WebP, 5 MB at most. Chair sign-ins last 30 days; exports need one from the last 15 minutes.
- Unknown and known emails get the same answer.
- Local email goes to Mailpit. Production uses Resend.

## Tasks

- [x] **1. Foundations.** D1 binding, migrations, secrets, staging environment, email sender, shared request guards. Proof: a test shows Better Auth's expected schema matches `migrations/`.
- [x] **2. Chair accounts.** Better Auth with email codes, invitations, `/api/me`, operator script. Proof: uninvited emails can't create accounts; an invitation works once and only for its email.
- [x] **3. Cycles and forms.** Create and edit cycles, versioned questions, starting form. Proof: tenant and role tests for every chapter route.
- [x] **4. Registration.** Submit, verify, resend, return, edit, withdraw. Proof: the registration tests in the spec.
- [x] **5. Chair tools.** List, detail, photo, export, erase, daily cleanup. Proof: chair-only answers never reach others; erasing removes the R2 file.
- [x] **6. Screens.** Sign-in, invitation, chapter, cycle, form editor, registration list, public form, PNM page.
- [x] **7. Check it for real.** Run it locally with Mailpit and register in a browser.

## Review focus

Each of these has a test or a browser check:

1. Someone submits twice, or from two phones at once: one PNM.
2. A chair edits the form while a PNM is typing: the submission is still accepted.
3. The deadline passes between submitting and entering the code: the code still works.
4. Deadlines around a daylight saving change: the time shown is the time the chair chose.
5. An iPhone photo that can't be decoded: a clear message, with nothing else lost.
