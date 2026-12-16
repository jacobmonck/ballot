import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  Attendance,
  ChairEvent,
  EventSignUp,
  EventInfo,
  MyRegistration,
  PnmRow,
  PublicEvent,
  Roster,
  Verified,
} from "../src/shared/api";
import { checkInState, helperMayCorrect } from "../src/shared/events";
import { hereStatement, waitingStatement } from "../src/worker/recruitment/attendance";
import type { EventRow } from "../src/worker/recruitment/events";
import {
  addEvent,
  Browser,
  codeFor,
  count,
  createChapter,
  fakeServices,
  member,
  openCycle,
  register,
  type Services,
  submit,
  submitAtEvent,
} from "./apiHelpers";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

let services: Services;
let slug: string;
let chapter: { id: string; slug: string };
let chair: Browser;
let cycle: Awaited<ReturnType<typeof openCycle>>;

beforeEach(async () => {
  services = fakeServices();
  slug = `e-${crypto.randomUUID().slice(0, 8)}`;
  chapter = await createChapter(slug);
  chair = await member(services, chapter, ["chair"]);
  cycle = await openCycle(chair, slug);
  services.emails.length = 0;
});
afterEach(() => vi.restoreAllMocks());

const eventsPath = () => `/api/chapters/${slug}/cycles/${cycle.id}/events`;
const audits = (action: string) => count(`audit_log WHERE chapter_id = '${chapter.id}' AND action = '${action}'`);

describe("the check-in window", () => {
  const event = { startsAt: 100 * HOUR_MS, endsAt: 102 * HOUR_MS };

  it("opens 30 minutes before the start and closes 30 minutes after the end", () => {
    expect(checkInState(event, event.startsAt - 30 * MINUTE_MS - 1)).toBe("early");
    expect(checkInState(event, event.startsAt - 30 * MINUTE_MS)).toBe("open");
    expect(checkInState(event, event.endsAt + 30 * MINUTE_MS)).toBe("open");
    expect(checkInState(event, event.endsAt + 30 * MINUTE_MS + 1)).toBe("over");
  });

  it("lets helpers correct it until a day after the end", () => {
    expect(helperMayCorrect(event, event.startsAt - 30 * MINUTE_MS - 1)).toBe(false);
    expect(helperMayCorrect(event, event.startsAt - 30 * MINUTE_MS)).toBe(true);
    expect(helperMayCorrect(event, event.endsAt + 24 * HOUR_MS)).toBe(true);
    expect(helperMayCorrect(event, event.endsAt + 24 * HOUR_MS + 1)).toBe(false);
  });
});

describe("events for chairs", () => {
  it("keeps the printed link when an event is changed", async () => {
    const event = await addEvent(chair, slug, cycle.id);
    expect(event.token).toMatch(/^\w{12}$/);
    expect(event.checkInUrl).toBe(`https://voting.test/e/${event.token}`);

    const response = await chair.send("PUT", `${eventsPath()}/${event.id}`, {
      title: "Moved",
      place: "Gym",
      description: "Bring a friend",
      startsAt: event.startsAt + HOUR_MS,
      endsAt: event.endsAt + HOUR_MS,
    });
    expect(response.status).toBe(200);
    const [saved] = (await (await chair.get(eventsPath())).json()) as ChairEvent[];
    expect(saved).toMatchObject({ title: "Moved", place: "Gym", checkInUrl: event.checkInUrl, here: 0 });
  });

  it("refuses an event that ends when it starts", async () => {
    const body = { title: "X", place: "Y", description: "", startsAt: 10, endsAt: 10 };
    expect((await chair.send("POST", eventsPath(), body)).status).toBe(400);
  });

  it("deletes an event with its attendance, and logs it", async () => {
    await register(services, cycle.token);
    const event = await addEvent(chair, slug, cycle.id);
    await env.DB.prepare(
      `INSERT INTO attendance (chapter_id, cycle_id, event_id, pnm_id, method, at)
       SELECT chapter_id, cycle_id, ?, id, 'code', 1 FROM pnm WHERE cycle_id = ?`,
    )
      .bind(event.id, cycle.id)
      .run();
    expect(await count(`attendance WHERE event_id = '${event.id}'`)).toBe(1);

    expect((await chair.send("DELETE", `${eventsPath()}/${event.id}`)).status).toBe(204);
    expect(await count(`attendance WHERE event_id = '${event.id}'`)).toBe(0);
    expect(await audits("event.delete")).toBe(1);
  });
});

describe("checking in", () => {
  const checkIn = (browser: Browser, token: string, rejoin?: boolean) =>
    browser.send("POST", `/api/pnm/${cycle.id}/check-in`, { event: token, rejoin });
  const rows = (eventId: string) => count(`attendance WHERE event_id = '${eventId}'`);
  const pnmId = async () =>
    ((await (await chair.get(`/api/chapters/${slug}/cycles/${cycle.id}/pnms`)).json()) as PnmRow[])[0]!.id;
  const list = (eventId: string) => `/api/chapters/${slug}/events/${eventId}`;
  const here = async (browser: Browser, eventId: string) =>
    (await (await browser.get(`${list(eventId)}/attendance`)).json()) as Attendance;
  const statusOf = async (id: string) =>
    (await env.DB.prepare("SELECT status FROM pnm WHERE id = ?").bind(id).first<{ status: string }>())!.status;

  it("counts a PNM once however often they scan", async () => {
    const pnm = await register(services, cycle.token);
    const event = await addEvent(chair, slug, cycle.id);
    const [first, second] = await Promise.all([checkIn(pnm, event.token), checkIn(pnm, event.token.toLowerCase())]);
    expect([first.status, second.status]).toEqual([200, 200]);
    const { at } = (await first.json()) as { at: number };
    expect(await second.json()).toEqual({ at });
    expect(await (await checkIn(pnm, event.token)).json()).toEqual({ at });
    expect(await rows(event.id)).toBe(1);
  });

  it("refuses events that aren't open or belong to another cycle", async () => {
    const pnm = await register(services, cycle.token);
    const early = await addEvent(chair, slug, cycle.id, { startsAt: Date.now() + HOUR_MS });
    const over = await addEvent(chair, slug, cycle.id, { startsAt: Date.now() - 5 * HOUR_MS });
    for (const { token } of [early, over]) {
      const response = await checkIn(pnm, token);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "check_in_closed" });
    }
    const other = await openCycle(chair, slug);
    expect((await checkIn(pnm, (await addEvent(chair, slug, other.id)).token)).status).toBe(404);
  });

  it("needs someone who withdrew to say they're back", async () => {
    const pnm = await register(services, cycle.token);
    const event = await addEvent(chair, slug, cycle.id);
    await pnm.send("POST", `/api/pnm/${cycle.id}/status`, { withdrawn: true });
    const refused = await checkIn(pnm, event.token);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "withdrawn" });
    expect(await rows(event.id)).toBe(0);

    expect((await checkIn(pnm, event.token, true)).status).toBe(200);
    expect(await statusOf(await pnmId())).toBe("registered");
  });

  it("lets a helper check someone in, bring them back, and undo it", async () => {
    const helper = await member(services, chapter, ["helper"]);
    const pnm = await register(services, cycle.token);
    const id = await pnmId();
    const event = await addEvent(chair, slug, cycle.id);
    await pnm.send("POST", `/api/pnm/${cycle.id}/status`, { withdrawn: true });

    const path = `${list(event.id)}/attendance/${id}`;
    expect((await helper.send("PUT", path)).status).toBe(409);
    expect((await helper.send("PUT", path, { rejoin: true })).status).toBe(200);
    expect(await statusOf(id)).toBe("registered");
    expect((await here(helper, event.id)).here).toEqual([{ pnmId: id, at: expect.any(Number) as number }]);

    expect((await helper.send("DELETE", path)).status).toBe(204);
    expect((await here(helper, event.id)).here).toEqual([]);
    expect(await audits("attendance.undo")).toBe(1);
  });

  it("gives helpers a day to correct the list, and chairs as long as they like", async () => {
    const helper = await member(services, chapter, ["helper"]);
    await register(services, cycle.token);
    const id = await pnmId();
    const ended = (hours: number) =>
      addEvent(chair, slug, cycle.id, {
        startsAt: Date.now() - (hours + 2) * HOUR_MS,
        endsAt: Date.now() - hours * HOUR_MS,
      });
    const recent = `${list((await ended(23)).id)}/attendance/${id}`;
    const old = `${list((await ended(25)).id)}/attendance/${id}`;
    expect((await helper.send("PUT", recent)).status).toBe(200);
    expect((await helper.send("PUT", old)).status).toBe(403);
    expect((await chair.send("PUT", old)).status).toBe(200);
    expect((await helper.send("DELETE", old)).status).toBe(403);
    expect((await chair.send("DELETE", old)).status).toBe(204);
  });

  it("never shows helpers an email or an answer", async () => {
    const helper = await member(services, chapter, ["helper"]);
    await register(services, cycle.token, { email: "private@school.test" });
    const event = await addEvent(chair, slug, cycle.id);
    await helper.send("PUT", `${list(event.id)}/attendance/${await pnmId()}`);

    const roster = await (await helper.get(list(event.id))).text();
    expect((JSON.parse(roster) as Roster).people).toMatchObject([{ name: "Marcus Reed", status: "registered" }]);
    const events = await (await helper.get(`/api/chapters/${slug}/events`)).text();
    expect(JSON.parse(events) as EventInfo[]).toMatchObject([{ title: "Meet the Brothers", here: 1 }]);
    const attendance = await (await helper.get(`${list(event.id)}/attendance`)).text();
    for (const body of [roster, events, attendance]) {
      expect(body).not.toContain("private@school.test");
      expect(body).not.toContain("answer to ");
    }
  });

  it("explains when the person was erased a moment ago", async () => {
    const helper = await member(services, chapter, ["helper"]);
    await register(services, cycle.token);
    const id = await pnmId();
    const event = await addEvent(chair, slug, cycle.id);
    await chair.send("DELETE", `/api/chapters/${slug}/cycles/${cycle.id}/pnms/${id}`);
    const response = await helper.send("PUT", `${list(event.id)}/attendance/${id}`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: "They're no longer registered." });
  });

  it("shows PNMs their events, and which ones they came to", async () => {
    const pnm = await register(services, cycle.token);
    const past = await addEvent(chair, slug, cycle.id, { title: "First", startsAt: Date.now() - HOUR_MS });
    await addEvent(chair, slug, cycle.id, { title: "Second", startsAt: Date.now() + 48 * HOUR_MS });
    await checkIn(pnm, past.token);
    const { events } = (await (await pnm.get(`/api/pnm/${cycle.id}`)).json()) as MyRegistration;
    expect(events.map(({ title, checkedInAt }) => [title, checkedInAt !== null])).toEqual([
      ["First", true],
      ["Second", false],
    ]);
  });

  it("tells anyone with the code about the event, without giving them the form outside its hours", async () => {
    const look = async (token: string) => {
      const response = await new Browser().get(`/api/events/${token}`);
      return (await response.json()) as PublicEvent;
    };
    const open = await look((await addEvent(chair, slug, cycle.id)).token);
    expect(open).toMatchObject({ checkIn: "open", event: { title: "Meet the Brothers" }, cycle: { id: cycle.id } });
    expect(open.form?.questions.length).toBeGreaterThan(0);
    expect(open.applyUrl).toBe(`https://voting.test/apply/${cycle.token}`);

    await env.DB.prepare("UPDATE cycle SET opens_at = 1, deadline_at = 2 WHERE id = ?").bind(cycle.id).run();
    const early = await look((await addEvent(chair, slug, cycle.id, { startsAt: Date.now() + HOUR_MS })).token);
    expect(early).toMatchObject({ checkIn: "early", form: null, applyUrl: null });
    expect((await new Browser().get("/api/events/NOPE")).status).toBe(404);
  });
});

describe("signing up at an event", () => {
  const close = () =>
    env.DB.prepare("UPDATE cycle SET opens_at = 1, deadline_at = 2 WHERE id = ?").bind(cycle.id).run();
  const enter = async (browser: Browser, codeId: string, email: string) =>
    browser.send("POST", `/api/codes/${codeId}/verify`, { code: await codeFor(services, email) });
  const sent = async (response: Response) => (await response.json()) as EventSignUp;
  const pnms = async () =>
    (
      await env.DB.prepare(
        `SELECT pnm.name, status, source, unconfirmed, method, person.email_verified_at AS verified
         FROM pnm JOIN person ON person.id = person_id LEFT JOIN attendance ON attendance.pnm_id = pnm.id
         WHERE pnm.cycle_id = ?`,
      )
        .bind(cycle.id)
        .all<Record<string, string | number | null>>()
    ).results;
  const waiting = async (eventId: string) =>
    ((await (await chair.get(`/api/chapters/${slug}/events/${eventId}/attendance`)).json()) as Attendance).waiting;
  const letIn = (browser: Browser, eventId: string, pendingId: string) =>
    browser.send("POST", `/api/chapters/${slug}/events/${eventId}/waiting/${pendingId}`);
  const resetSends = () => env.DB.prepare("DELETE FROM send_count").run();
  const useUpEmails = () =>
    env.DB.prepare("INSERT INTO send_count (scope, day, sent, last_sent_at) VALUES (?, ?, 90, 1)")
      .bind(`chapter:${chapter.id}`, new Date().toISOString().slice(0, 10))
      .run();

  it("registers and checks in someone new after the deadline, with one code", async () => {
    await close();
    const event = await addEvent(chair, slug, cycle.id);
    const browser = new Browser();
    expect((await submit(browser, cycle.token)).status).toBe(403);

    const response = await submitAtEvent(browser, event.token);
    expect(response.status).toBe(201);
    const { codeId, emailed } = await sent(response);
    expect(emailed).toBe(true);
    const verified = await enter(browser, codeId!, "marcus@school.test");
    expect(await verified.json()).toEqual<Verified>({ cycleId: cycle.id, existing: false });
    expect(await pnms()).toMatchObject([{ name: "Marcus Reed", unconfirmed: 0, method: "code" }]);
    const mine = (await (await browser.get(`/api/pnm/${cycle.id}`)).json()) as MyRegistration;
    expect(mine.events[0]!.checkedInAt).not.toBeNull();
  });

  it("is refused outside check-in, and once the cycle is closed for good", async () => {
    const early = await addEvent(chair, slug, cycle.id, { startsAt: Date.now() + HOUR_MS });
    const response = await submitAtEvent(new Browser(), early.token);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "check_in_closed" });

    const open = await addEvent(chair, slug, cycle.id);
    await env.DB.prepare("UPDATE cycle SET closed_at = 1 WHERE id = ?").bind(cycle.id).run();
    expect((await submitAtEvent(new Browser(), open.token)).status).toBe(403);
  });

  it("follows an event that moves, even while someone waits for their email", async () => {
    const move = (eventId: string, startsAt: number) =>
      chair.send("PUT", `${eventsPath()}/${eventId}`, {
        title: "Moved",
        place: "Gym",
        description: "",
        startsAt,
        endsAt: startsAt + HOUR_MS,
      });
    const event = await addEvent(chair, slug, cycle.id);
    const browser = new Browser();
    const { codeId } = await sent(await submitAtEvent(browser, event.token));
    await move(event.id, Date.now() - 24 * HOUR_MS);
    expect((await enter(browser, codeId!, "marcus@school.test")).status).toBe(200);
    expect(await pnms()).toMatchObject([{ method: "code" }]);

    expect((await submitAtEvent(new Browser(), event.token, { email: "late@school.test" })).status).toBe(403);
    await move(event.id, Date.now());
    expect((await submitAtEvent(new Browser(), event.token, { email: "late@school.test" })).status).toBe(201);
  });

  it("keeps an earlier registration and checks that person in", async () => {
    const before = await register(services, cycle.token, { name: "First Name" });
    await before.send("POST", `/api/pnm/${cycle.id}/status`, { withdrawn: true });
    await resetSends();
    services.emails.length = 0;
    const event = await addEvent(chair, slug, cycle.id);
    const browser = new Browser();
    const { codeId } = await sent(await submitAtEvent(browser, event.token, { name: "Second Name" }));
    const verified = await enter(browser, codeId!, "marcus@school.test");
    expect(await verified.json()).toMatchObject({ existing: true });
    expect(await pnms()).toMatchObject([{ name: "First Name", status: "registered", method: "code" }]);
  });

  it("reads few rows each time a busy event's list is refreshed", async () => {
    const { id } = await addEvent(chair, slug, cycle.id);
    const event = (await env.DB.prepare("SELECT * FROM event WHERE id = ?").bind(id).first<EventRow>())!;
    // 200 people here, 60 of them let in by a helper, and 30 more waiting.
    const numbers = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)";
    const add = (total: number, sql: string) =>
      env.DB.prepare(sql.replace("SELECT", `${numbers} SELECT`)).bind(total, chapter.id, cycle.id, id);
    const key = (name: string) => `'${name}-' || ?4 || i`;
    await env.DB.prepare(
      "INSERT INTO photo (id, chapter_id, r2_key, content_type, created_at) VALUES (?1, ?2, ?1, 'image/jpeg', 1)",
    )
      .bind(`photo-${id}`, chapter.id)
      .run();
    await env.DB.batch([
      add(
        200,
        `INSERT INTO person (id, chapter_id, email, created_at) SELECT ${key("p")}, ?2, i || '@busy.test', ?3 IS NOT ?4 FROM n`,
      ),
      add(
        200,
        `INSERT INTO pnm (id, chapter_id, cycle_id, person_id, name, form_version, answers, created_at, updated_at)
                SELECT ${key("n")}, ?2, ?3, ${key("p")}, 'Someone', 1, '{}', 1, 1 FROM n`,
      ),
      add(
        200,
        `INSERT INTO attendance (chapter_id, cycle_id, event_id, pnm_id, method, at)
                SELECT ?2, ?3, ?4, ${key("n")}, 'code', i FROM n`,
      ),
      add(
        90,
        `INSERT INTO pending_registration (id, chapter_id, cycle_id, event_id, email, name, form_version, answers, photo_id, created_at)
               SELECT ${key("w")}, ?2, ?3, ?4, (i + 140) || '@busy.test', 'Someone', 1, '{}', 'photo-' || ?4, i FROM n`,
      ),
    ]);

    const [here, unconfirmed] = [await hereStatement(event).all(), await waitingStatement(event).all()];
    expect([here.results.length, unconfirmed.results.length]).toEqual([200, 30]);
    expect(here.meta.rows_read + unconfirmed.meta.rows_read).toBeLessThan(1_000);
  });

  it("saves the sign-up without a code when the day's emails are used up", async () => {
    await useUpEmails();
    const event = await addEvent(chair, slug, cycle.id);
    const response = await submitAtEvent(new Browser(), event.token);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ codeId: null, emailed: false });
    expect(await count(`pnm_code WHERE cycle_id = '${cycle.id}'`)).toBe(0);
    expect(await waiting(event.id)).toMatchObject([{ name: "Marcus Reed" }]);
    // The normal form still refuses, since nobody there could let them in.
    expect((await submit(new Browser(), cycle.token, { email: "web@school.test" })).status).toBe(503);
  });

  it("lists someone whose email failed, once, until they are in", async () => {
    const event = await addEvent(chair, slug, cycle.id);
    services.failEmail = true;
    expect(await sent(await submitAtEvent(new Browser(), event.token, { name: "Typo" }))).toMatchObject({
      emailed: false,
    });
    await submitAtEvent(new Browser(), event.token, { name: "Marcus Reed" });
    const [person, ...others] = await waiting(event.id);
    expect(person!.name).toBe("Marcus Reed");
    expect(others).toEqual([]);

    const helper = await (async () => {
      services.failEmail = false;
      return member(services, chapter, ["helper"]);
    })();
    expect((await letIn(helper, event.id, person!.id)).status).toBe(200);
    expect(await waiting(event.id)).toEqual([]);
    expect(await pnms()).toMatchObject([
      { name: "Marcus Reed", unconfirmed: 1, source: "form", method: "helper", verified: null },
    ]);
    expect(await audits("attendance.let_in")).toBe(1);
  });

  it("still accepts the waiting phone's own code after letting them in", async () => {
    const event = await addEvent(chair, slug, cycle.id);
    const browser = new Browser();
    const { codeId } = await sent(await submitAtEvent(browser, event.token));
    await letIn(chair, event.id, (await waiting(event.id))[0]!.id);
    expect((await enter(browser, codeId!, "marcus@school.test")).status).toBe(200);
    expect((await browser.get(`/api/pnm/${cycle.id}`)).status).toBe(200);
    expect(await pnms()).toMatchObject([{ name: "Marcus Reed", unconfirmed: 0, method: "helper" }]);
  });

  it("never shows an email's real owner the details of someone let in with it", async () => {
    const event = await addEvent(chair, slug, cycle.id);
    await submitAtEvent(new Browser(), event.token, { name: "Stranger" });
    await letIn(chair, event.id, (await waiting(event.id))[0]!.id);
    await resetSends();
    services.emails.length = 0;

    const owner = new Browser();
    const asked = await owner.send("POST", `/api/pnm/${cycle.id}/code`, {
      email: "marcus@school.test",
      turnstile: "token",
    });
    expect(asked.status).toBe(201);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(services.emails).toEqual([]);

    await resetSends();
    const { codeId } = await sent(await submit(owner, cycle.token, { name: "Real Owner" }));
    const verified = await enter(owner, codeId!, "marcus@school.test");
    expect(await verified.json()).toMatchObject({ existing: false });
    expect(await pnms()).toMatchObject([{ name: "Real Owner", unconfirmed: 0, method: "helper" }]);
    expect(await (await owner.get(`/api/pnm/${cycle.id}`)).text()).not.toContain("Stranger");
  });

  it("makes one person when they are let in just as they enter their code", async () => {
    const event = await addEvent(chair, slug, cycle.id);
    const browser = new Browser();
    const { codeId } = await sent(await submitAtEvent(browser, event.token));
    const [person] = await waiting(event.id);
    const [, verified] = await Promise.all([
      letIn(chair, event.id, person!.id),
      enter(browser, codeId!, "marcus@school.test"),
    ]);
    expect(verified.status).toBe(200);
    expect(await pnms()).toHaveLength(1);
    expect(await pnms()).toMatchObject([{ unconfirmed: 0 }]);
  });

  it("only lets in people waiting at that event, while check-in is open", async () => {
    const event = await addEvent(chair, slug, cycle.id);
    const other = await addEvent(chair, slug, cycle.id);
    await submitAtEvent(new Browser(), event.token);
    const [person] = await waiting(event.id);
    expect(await waiting(other.id)).toEqual([]);
    expect((await letIn(chair, other.id, person!.id)).status).toBe(404);

    await env.DB.prepare("UPDATE event SET starts_at = 1, ends_at = 2 WHERE id = ?").bind(event.id).run();
    expect(await waiting(event.id)).toEqual([]);
    expect((await letIn(chair, event.id, person!.id)).status).toBe(403);
  });

  it("asks before letting in someone whose email belongs to a person who withdrew", async () => {
    const before = await register(services, cycle.token);
    await before.send("POST", `/api/pnm/${cycle.id}/status`, { withdrawn: true });
    await resetSends();
    const event = await addEvent(chair, slug, cycle.id);
    await submitAtEvent(new Browser(), event.token);
    const [person] = await waiting(event.id);
    const refused = await letIn(chair, event.id, person!.id);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "withdrawn" });
    expect(await pnms()).toMatchObject([{ status: "withdrawn", method: null }]);

    const path = `/api/chapters/${slug}/events/${event.id}/waiting/${person!.id}`;
    expect((await chair.send("POST", path, { rejoin: true })).status).toBe(200);
    expect(await pnms()).toMatchObject([{ status: "registered", method: "helper" }]);
  });

  it("still limits sign-ups when no more emails can go out", async () => {
    await useUpEmails();
    const event = await addEvent(chair, slug, cycle.id);
    const browser = new Browser();
    expect((await submitAtEvent(browser, event.token)).status).toBe(201);
    expect((await submitAtEvent(browser, event.token)).status).toBe(429);

    expect(await count(`photo WHERE chapter_id = '${chapter.id}'`)).toBe(1);
  });

  it("holds a limited number of sign-ups per event, and fewer from one network", async () => {
    const event = await addEvent(chair, slug, cycle.id);
    const [crowd, elsewhere] = [new Browser(), new Browser()];
    const signUp = async (browser: Browser, name: string) =>
      (await submitAtEvent(browser, event.token, { email: `${name}@school.test` })).status;
    const used = (scope: string, times: number) =>
      env.DB.prepare("UPDATE send_count SET sent = ? WHERE scope LIKE ?").bind(times, scope).run();

    expect(await signUp(crowd, "first")).toBe(201);
    await used(`event:${event.id}:%`, 300);
    expect(await signUp(crowd, "second")).toBe(503);
    // No email went out, so the chapter's day isn't charged for one.
    const today = (await env.DB.prepare("SELECT sent FROM send_count WHERE scope = ?")
      .bind(`chapter:${chapter.id}`)
      .first<{ sent: number }>())!;
    expect(today.sent).toBe(1);
    expect(await signUp(elsewhere, "third")).toBe(201);

    // Only one of two at once gets the last place.
    await used(`event:${event.id}`, 499);
    const last = await Promise.all([signUp(new Browser(), "fourth"), signUp(new Browser(), "fifth")]);
    expect(last.toSorted()).toEqual([201, 503]);
    expect(await count(`photo WHERE chapter_id = '${chapter.id}'`)).toBe(3);
  });

  it("sends another code after the deadline until shortly after check-in closes", async () => {
    await close();
    const event = await addEvent(chair, slug, cycle.id);
    const browser = new Browser();
    const { codeId } = await sent(await submitAtEvent(browser, event.token));
    const resend = async (endedMinutesAgo: number) => {
      await resetSends();
      await env.DB.prepare("UPDATE event SET starts_at = 1, ends_at = ? WHERE id = ?")
        .bind(Date.now() - endedMinutesAgo * MINUTE_MS, event.id)
        .run();
      return (await browser.send("POST", `/api/codes/${codeId}/resend`)).status;
    };
    expect(await resend(39)).toBe(200);
    expect(await resend(41)).toBe(403);
  });
});
