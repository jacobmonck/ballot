import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChairEvent, CycleDetail, PnmDetail, PnmRow } from "../src/shared/api";
import { app } from "../src/worker/app";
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
  submit,
} from "./apiHelpers";

let services: Services;
beforeEach(() => {
  services = fakeServices();
});
afterEach(() => vi.restoreAllMocks());

// Every route that reads or changes one chapter's data. A route missing from here fails the first test.
type Ids = { slug: string; cycle: string; pnm: string; photo: string; event: string };
// Who may use it: anyone in the chapter, helpers and chairs, or only chairs.
type Access = "member" | "helper" | "chair";
const ROUTES: { route: string; method: string; path: (ids: Ids) => string; access: Access }[] = [
  { route: "/:chapter", method: "GET", path: () => "", access: "member" },
  { route: "/:chapter/cycles", method: "GET", path: () => "/cycles", access: "chair" },
  { route: "/:chapter/cycles", method: "POST", path: () => "/cycles", access: "chair" },
  { route: "/:chapter/cycles/:cycle", method: "GET", path: ({ cycle }) => `/cycles/${cycle}`, access: "chair" },
  { route: "/:chapter/cycles/:cycle", method: "PUT", path: ({ cycle }) => `/cycles/${cycle}`, access: "chair" },
  {
    route: "/:chapter/cycles/:cycle/form",
    method: "PUT",
    path: ({ cycle }) => `/cycles/${cycle}/form`,
    access: "chair",
  },
  {
    route: "/:chapter/cycles/:cycle/pnms",
    method: "GET",
    path: ({ cycle }) => `/cycles/${cycle}/pnms`,
    access: "chair",
  },
  {
    route: "/:chapter/cycles/:cycle/pnms/export",
    method: "GET",
    path: ({ cycle }) => `/cycles/${cycle}/pnms/export`,
    access: "chair",
  },
  {
    route: "/:chapter/cycles/:cycle/pnms/import",
    method: "POST",
    path: ({ cycle }) => `/cycles/${cycle}/pnms/import`,
    access: "chair",
  },
  {
    route: "/:chapter/cycles/:cycle/pnms/:pnm/photo",
    method: "POST",
    path: ({ cycle, pnm }) => `/cycles/${cycle}/pnms/${pnm}/photo`,
    access: "chair",
  },
  {
    route: "/:chapter/cycles/:cycle/pnms/:pnm",
    method: "GET",
    path: ({ cycle, pnm }) => `/cycles/${cycle}/pnms/${pnm}`,
    access: "chair",
  },
  {
    route: "/:chapter/cycles/:cycle/pnms/:pnm",
    method: "DELETE",
    path: ({ cycle, pnm }) => `/cycles/${cycle}/pnms/${pnm}`,
    access: "chair",
  },
  {
    route: "/:chapter/cycles/:cycle/events",
    method: "GET",
    path: ({ cycle }) => `/cycles/${cycle}/events`,
    access: "chair",
  },
  {
    route: "/:chapter/cycles/:cycle/events",
    method: "POST",
    path: ({ cycle }) => `/cycles/${cycle}/events`,
    access: "chair",
  },
  {
    route: "/:chapter/cycles/:cycle/events/:event",
    method: "PUT",
    path: ({ cycle, event }) => `/cycles/${cycle}/events/${event}`,
    access: "chair",
  },
  {
    route: "/:chapter/cycles/:cycle/events/:event",
    method: "DELETE",
    path: ({ cycle, event }) => `/cycles/${cycle}/events/${event}`,
    access: "chair",
  },
  {
    route: "/:chapter/cycles/:cycle/rooms",
    method: "GET",
    path: ({ cycle }) => `/cycles/${cycle}/rooms`,
    access: "chair",
  },
  {
    route: "/:chapter/cycles/:cycle/rooms",
    method: "POST",
    path: ({ cycle }) => `/cycles/${cycle}/rooms`,
    access: "chair",
  },
  {
    route: "/:chapter/cycles/:cycle/rooms/:code/photos",
    method: "POST",
    path: ({ cycle }) => `/cycles/${cycle}/rooms/NOROOM/photos`,
    access: "chair",
  },
  { route: "/:chapter/photos/:photo", method: "GET", path: ({ photo }) => `/photos/${photo}`, access: "helper" },
  { route: "/:chapter/events", method: "GET", path: () => "/events", access: "helper" },
  { route: "/:chapter/events/:event", method: "GET", path: ({ event }) => `/events/${event}`, access: "helper" },
  {
    route: "/:chapter/events/:event/attendance",
    method: "GET",
    path: ({ event }) => `/events/${event}/attendance`,
    access: "helper",
  },
  {
    route: "/:chapter/events/:event/waiting/:pending",
    method: "POST",
    path: ({ event }) => `/events/${event}/waiting/nobody`,
    access: "helper",
  },
  {
    route: "/:chapter/events/:event/attendance/:pnm",
    method: "PUT",
    path: ({ event, pnm }) => `/events/${event}/attendance/${pnm}`,
    access: "helper",
  },
  {
    route: "/:chapter/events/:event/attendance/:pnm",
    method: "DELETE",
    path: ({ event, pnm }) => `/events/${event}/attendance/${pnm}`,
    access: "helper",
  },
];

// A chapter with a chair, an open cycle and one registered PNM.
async function chapterWithPnm(slug: string) {
  const chapter = await createChapter(slug);
  const chair = await member(services, chapter, ["chair"]);
  const cycle = await openCycle(chair, slug);
  const pnmBrowser = await register(services, cycle.token, { email: `pnm@${slug}.test` });
  const [row] = (await (await chair.get(`/api/chapters/${slug}/cycles/${cycle.id}/pnms`)).json()) as PnmRow[];
  const event = (await addEvent(chair, slug, cycle.id)).id;
  const ids = { slug, cycle: cycle.id, pnm: row!.id, photo: row!.photoUrl!.split("/").at(-1)!, event };
  return { chapter, chair, cycle, ids, row: row!, pnmBrowser };
}

const call = (browser: Browser, slug: string, { method, path }: (typeof ROUTES)[number], ids: Ids) =>
  method === "GET"
    ? browser.get(`/api/chapters/${slug}${path(ids)}`)
    : browser.send(method, `/api/chapters/${slug}${path(ids)}`);

describe("tenant isolation", () => {
  it("has every chapter route in its list", () => {
    const registered = app.routes
      .filter(({ path, method }) => path.startsWith("/api/chapters") && method !== "ALL" && !path.endsWith("*"))
      .map(({ method, path }) => `${method} ${path.replace("/api/chapters", "")}`);
    const listed = ROUTES.map(({ method, route }) => `${method} ${route}`);
    expect([...new Set(registered)].toSorted()).toEqual(listed.toSorted());
  });

  it("keeps strangers, other chapters, lower roles and PNMs out of every route", async () => {
    const ours = await chapterWithPnm("ours");
    const theirs = await chapterWithPnm("theirs");
    const helper = await member(services, ours.chapter, ["helper"]);
    const adminOnly = await member(services, ours.chapter, ["admin"]);

    for (const route of ROUTES) {
      const name = `${route.method} ${route.route}`;
      expect((await call(new Browser(), "ours", route, ours.ids)).status, `${name} signed out`).toBe(401);
      expect((await call(ours.pnmBrowser, "ours", route, ours.ids)).status, `${name} as a PNM`).toBe(401);
      expect((await call(theirs.chair, "ours", route, ours.ids)).status, `${name} as an outsider`).toBe(404);
      if (route.access === "chair") {
        expect((await call(helper, "ours", route, ours.ids)).status, `${name} as a helper`).toBe(403);
      }
      if (route.access !== "member") {
        expect((await call(adminOnly, "ours", route, ours.ids)).status, `${name} as only an admin`).toBe(403);
      }
      // Their ids, through our own chapter's address.
      if (/:(cycle|photo|event)/.test(route.route)) {
        expect((await call(ours.chair, "ours", route, theirs.ids)).status, `${name} with their id`).toBe(404);
      }
    }
    // Nothing above removed anyone.
    expect(
      (await theirs.chair.get(`/api/chapters/theirs/cycles/${theirs.ids.cycle}/pnms/${theirs.ids.pnm}`)).status,
    ).toBe(200);
  });

  it("refuses rows that link two chapters, even straight in the database", async () => {
    const ours = await chapterWithPnm("link-a");
    const theirs = await chapterWithPnm("link-b");
    const move = env.DB.prepare("UPDATE pnm SET cycle_id = ? WHERE id = ?").bind(theirs.ids.cycle, ours.ids.pnm);
    await expect(move.run()).rejects.toThrow(/FOREIGN KEY/);
  });
});

describe("cycles and forms", () => {
  it("starts with the chapter's own name in the questions", async () => {
    await createChapter("start", "Phi Test");
    const chapter = await env.DB.prepare("SELECT id, slug FROM chapter WHERE slug = 'start'").first<{
      id: string;
      slug: string;
    }>();
    const { detail } = await openCycle(await member(services, chapter!, ["chair"]), "start");
    expect(detail.form.questions.map(({ label }) => label)).toContain("What are you hoping to get out of Phi Test?");
    expect(detail.form.questions.filter(({ audience }) => audience === "chairs").map(({ id }) => id)).toEqual([
      "phone",
      "source",
      "access",
    ]);
  });

  it("refuses a deadline before the opening time, and a choice with one option", async () => {
    const chair = await member(services, await createChapter("rules"), ["chair"]);
    const bad = await chair.send("POST", "/api/chapters/rules/cycles", { name: "X", opensAt: 20, deadlineAt: 10 });
    expect(bad.status).toBe(400);

    const { id, detail } = await openCycle(chair, "rules");
    const question = { ...detail.form.questions[0]!, type: "choice", options: ["Only one"] };
    const form = await chair.send("PUT", `/api/chapters/rules/cycles/${id}/form`, {
      baseVersion: 1,
      questions: [question],
    });
    expect(form.status).toBe(400);
  });

  it("refuses to save over a form someone else has changed", async () => {
    const chair = await member(services, await createChapter("conflict"), ["chair"]);
    const { id, detail } = await openCycle(chair, "conflict");
    const save = () =>
      chair.send("PUT", `/api/chapters/conflict/cycles/${id}/form`, {
        baseVersion: 1,
        questions: detail.form.questions,
      });
    expect(((await (await save()).json()) as CycleDetail).form.version).toBe(2);
    expect((await save()).status).toBe(409);
  });
});

describe("registrations for chairs", () => {
  it("shows every answer with who may see it", async () => {
    const { chair, ids } = await chapterWithPnm("detail");
    const detail = (await (
      await chair.get(`/api/chapters/detail/cycles/${ids.cycle}/pnms/${ids.pnm}`)
    ).json()) as PnmDetail;
    expect(detail).toMatchObject({ name: "Marcus Reed", email: "pnm@detail.test", summary: "answer to major" });
    expect(detail.answers).toContainEqual({ label: "Phone number", answer: "answer to phone", audience: "chairs" });
  });

  it("serves the photo without letting the browser keep it", async () => {
    const { chair, row } = await chapterWithPnm("photo");
    const response = await chair.get(row.photoUrl!);
    expect(response.headers.get("Content-Type")).toBe("image/jpeg");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await response.arrayBuffer();
  });

  it("exports with formulas made harmless, logs it, and needs a recent sign-in", async () => {
    const { chair, cycle, ids } = await chapterWithPnm("export");
    await register(services, cycle.token, { email: "trick@export.test", name: "=HYPERLINK(1)" });
    const path = `/api/chapters/export/cycles/${ids.cycle}/pnms/export`;
    const csv = await (await chair.get(path)).text();
    expect(csv.split("\r\n")[0]).toContain("Registered,Status,Name,Goes by,Email,Major");
    expect(csv).toContain("'=HYPERLINK(1)");
    expect(await env.DB.prepare("SELECT action FROM audit_log WHERE action = 'pnm.export'").first()).not.toBeNull();

    await env.DB.prepare(`UPDATE "session" SET "createdAt" = ?`)
      .bind(new Date(Date.now() - 16 * 60_000).toISOString())
      .run();
    expect(await (await chair.get(path)).json()).toMatchObject({ code: "sign_in_again" });
  });

  it("shows which events someone came to, in the list, their details and the export", async () => {
    const { chair, ids, pnmBrowser, cycle } = await chapterWithPnm("came");
    const path = `/api/chapters/came/cycles/${ids.cycle}/pnms`;
    const [event] = (await (await chair.get(`/api/chapters/came/cycles/${ids.cycle}/events`)).json()) as ChairEvent[];
    // The same title again, later.
    await addEvent(chair, "came", cycle.id, { startsAt: event!.startsAt + 1_000 });
    const token = event!.checkInUrl.split("/").at(-1);
    await pnmBrowser.send("POST", `/api/pnm/${ids.cycle}/check-in`, { event: token });

    const [row] = (await (await chair.get(path)).json()) as PnmRow[];
    expect(row).toMatchObject({ events: 1, imported: false, unconfirmed: false });
    const detail = (await (await chair.get(`${path}/${ids.pnm}`)).json()) as PnmDetail;
    expect(detail.attended).toEqual([{ title: "Meet the Brothers", at: expect.any(Number) as number }]);
    const [header, line] = (await (await chair.get(`${path}/export`)).text()).split("\r\n");
    expect(header).toMatch(/,Meet the Brothers,Meet the Brothers$/);
    expect(line).toMatch(/,Yes,No$/);

    await chair.send("DELETE", `${path}/${ids.pnm}`);
    expect(await count(`attendance WHERE event_id = '${event!.id}'`)).toBe(0);
  });

  it("needs a recent sign-in to erase someone", async () => {
    const { chair, ids } = await chapterWithPnm("stale");
    const path = `/api/chapters/stale/cycles/${ids.cycle}/pnms/${ids.pnm}`;
    await env.DB.prepare(`UPDATE "session" SET "createdAt" = ?`)
      .bind(new Date(Date.now() - 16 * 60_000).toISOString())
      .run();
    const response = await chair.send("DELETE", path);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "sign_in_again" });
    expect((await chair.get(path)).status).toBe(200);
  });

  it("erases everything about one person and nobody else", async () => {
    const { chair, cycle, ids, pnmBrowser } = await chapterWithPnm("erase");
    await register(services, cycle.token, { email: "stays@erase.test" });
    await env.DB.prepare("DELETE FROM send_count").run();
    await submit(new Browser(), cycle.token, { email: "pnm@erase.test" });
    const { results } = await env.DB.prepare(
      "SELECT r2_key FROM photo WHERE chapter_id = (SELECT id FROM chapter WHERE slug = 'erase')",
    ).all<{ r2_key: string }>();
    expect(results).toHaveLength(3);

    expect((await chair.send("DELETE", `/api/chapters/erase/cycles/${ids.cycle}/pnms/${ids.pnm}`)).status).toBe(204);

    const left = await Promise.all(results.map(({ r2_key }) => env.PHOTOS.head(r2_key)));
    expect(left.filter(Boolean)).toHaveLength(1);
    expect(await env.DB.prepare("SELECT 1 FROM person WHERE email = 'pnm@erase.test'").first()).toBeNull();
    expect(
      await env.DB.prepare("SELECT 1 FROM pending_registration WHERE email = 'pnm@erase.test'").first(),
    ).toBeNull();
    expect(await env.DB.prepare("SELECT 1 FROM person WHERE email = 'stays@erase.test'").first()).not.toBeNull();
    expect((await pnmBrowser.get(`/api/pnm/${ids.cycle}`)).status).toBe(401);
    expect(await count(`audit_log WHERE action = 'pnm.erase' AND target_id = '${ids.pnm}'`)).toBe(1);
  });
});
