import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Attendance, ChairEvent, EventInfo, MyRegistration, PnmRow, PublicEvent, Roster } from "../src/shared/api";
import { checkInState, helperMayCorrect } from "../src/shared/events";
import {
  addEvent,
  Browser,
  count,
  createChapter,
  fakeServices,
  member,
  openCycle,
  register,
  type Services,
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
