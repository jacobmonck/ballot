# 12. Open questions and risks

## Needed from Jacob before Phase 0

1. **Domain: answered.** The pilot uses `ballot.monck.dev` with emailed codes only. A product domain is needed before Phase 2, when members start adding passkeys.
2. **Cloudflare plan: answered.** The account is on the free plan and Jacob can upgrade. Building can start on it. Upgrade before real PNMs register, for higher CPU limits and 30-day D1 recovery instead of 7.
3. **What is the date of AKPsi's first spring rush event?** Jacob confirmed Spring 2027. The exact date is still needed.

## Needed before Phase 1

4. **Starting form: answered.** See the [registration design](../superpowers/specs/2026-12-15-registration-design.md). Still open: does AKPsi or the school set eligibility rules, such as GPA or year?
5. **How does check-in work now: answered.** PNMs scan a code to a Google Form, upload a picture and pick the event. Ballot prints a code for each event instead, so no screen is needed. See the [events design](../superpowers/specs/2026-12-15-events-check-in-design.md).
6. **Cloudflare Email Sending or Resend?** Cloudflare keeps everything in one place but was in beta with unpublished daily limits. Resend is established, but another company handles addresses. **Recommendation:** Resend for the pilot, unless Cloudflare's is out of beta by then.
7. **Who is the contact for a PNM's privacy request?** Their name goes on the registration page.
8. **Can PNMs edit their answers or photo after registering?** **Recommendation:** yes, until the deadline.
9. **CSV imports: answered.** An email column is required, because PNMs are matched by email. Rows without one are listed and skipped. The import into a standalone room is unchanged.
10. **Who are the pilot's chairs and helpers?** Their emails are needed to create accounts.

## Needed before Phase 2

11. **May a member see their own past comments after voting?** The plan says yes, until they are erased.
12. **Can a chair hide a comment without telling its author?** **Recommendation:** the author sees that it was hidden, and why.
13. **How do inactive, alumni and provisional members fit?** The plan has only active and inactive.

## Needed before Phase 3

14. **May the chair vote?** The plan says yes, from their own phone, as today.
15. **Should members see totals after a reveal on their phones?** The plan keeps today's answer, which is no.
16. **Is a class size always known before voting?** The plan requires one, because it is also the Yes limit.

## Needed before Phase 4

17. **When does a cycle close?** Erasure counts from that day. **Recommendation:** a chair closes it, with reminders once every bid is settled.
18. **Do profiles of PNMs who join follow the same one-year limit?** **Recommendation:** yes. Their membership is a separate record.
19. **Do the university or national organization have rules on recruitment records?** Someone should ask AKPsi's national office.

## Assumptions to check

| Assumption                                                     | How to check                             |
| -------------------------------------------------------------- | ---------------------------------------- |
| Better Auth runs reliably on Workers                           | Phase 0 test                             |
| iPhones hand over photos in a format the browser can re-encode | Try several phones in Phase 1            |
| Emailed codes arrive quickly at school addresses               | Send to real school mailboxes in Phase 0 |
| PNMs stay signed in between registering and the event          | Measure in the pilot                     |
| Venues have enough signal                                      | Visit one before the pilot               |
| Members will write comments if it takes seconds                | Phase 2 trial                            |
| Chairs accept not seeing live Yes and No counts                | Ask before Phase 3                       |

## Main risks

| Risk                                                 | Likelihood | Harm   | Response                                                          |
| ---------------------------------------------------- | ---------- | ------ | ----------------------------------------------------------------- |
| Spring rush comes before the pilot is ready          | High       | Low    | The current form and CSV import still work                        |
| The scope is too large for a very small team by fall | Medium     | High   | Phases 1 and 2 are useful alone; standalone voting is the backup  |
| The alarm change erases a room too early             | Low        | High   | Ship it alone, first, with failure tests                          |
| Better Auth proves unreliable on Workers             | Medium     | Medium | The fallback sign-in module                                       |
| A tenant isolation mistake                           | Low        | High   | Guards, composite keys and a test for every route                 |
| Comments turn cruel or discriminatory                | Medium     | High   | Authors visible to chairs, hiding, reminders while writing        |
| Sign-in trouble delays voting night                  | Medium     | Medium | Ask everyone to sign in days before; door flow; standalone backup |
| Free-text answers collect sensitive details          | Medium     | Medium | Form warnings, limited visibility and retention                   |

## If time runs short

Cut in this order: branding, the coverage view, invitations for accepted PNMs, the audit log screen (keep writing the log), the bid list (use an export), then interactions. Don't cut tenant isolation, erasure, the discussion step or the failure tests for Finalize.
