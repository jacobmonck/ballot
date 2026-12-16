import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChairEvent } from "../src/shared/api";
import { checkInState, helperMayCorrect } from "../src/shared/events";
import {
  addEvent,
  type Browser,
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
