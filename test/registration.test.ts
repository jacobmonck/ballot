import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CodeSent, CycleDetail, MyRegistration, PublicForm, Verified } from "../src/shared/api";
import { cleanUp } from "../src/worker/scheduled";
import {
  Browser,
  codeFor,
  count,
  createChapter,
  fakeServices,
  goodAnswers,
  JPEG,
  member,
  openCycle,
  register,
  type Services,
  submit,
  upload,
} from "./apiHelpers";

const DAY_MS = 86_400_000;
let services: Services;
let slug: string;
let chapterId: string;
let chair: Browser;
let cycle: Awaited<ReturnType<typeof openCycle>>;

beforeEach(async () => {
  services = fakeServices();
  slug = `c-${crypto.randomUUID().slice(0, 8)}`;
  const chapter = await createChapter(slug);
  chapterId = chapter.id;
  chair = await member(services, chapter, ["chair"]);
  cycle = await openCycle(chair, slug);
  services.emails.length = 0;
});
afterEach(() => vi.restoreAllMocks());

const pnmCount = () => count(`pnm WHERE cycle_id = '${cycle.id}'`);
const ours = (table: string) => count(`${table} WHERE chapter_id = '${chapterId}'`);
const files = async () => (await env.PHOTOS.list({ prefix: `chapter/${chapterId}/` })).objects.length;
const resetSends = () => env.DB.prepare("DELETE FROM send_count").run();
const verify = (browser: Browser, codeId: string, code: string) =>
  browser.send("POST", `/api/codes/${codeId}/verify`, { code });
const mine = async (browser: Browser) => (await (await browser.get(`/api/pnm/${cycle.id}`)).json()) as MyRegistration;
const wrongFor = (code: string) => (code === "000000" ? "111111" : "000000");
const update = (sql: string) => env.DB.prepare(`UPDATE cycle SET ${sql} WHERE id = ?`).bind(cycle.id).run();

describe("registering", () => {
  it("counts only once the emailed code is entered, then shows the PNM their registration", async () => {
    const browser = new Browser();
    const response = await submit(browser, cycle.token, { email: " Marcus@School.test " });
    expect(response.status).toBe(201);
    const { codeId } = (await response.json()) as CodeSent;
    expect(await pnmCount()).toBe(0);
    expect((await browser.get(`/api/pnm/${cycle.id}`)).status).toBe(401);

    const code = await codeFor(services, "marcus@school.test");
    const stored = await env.DB.prepare("SELECT * FROM pnm_code WHERE id = ?").bind(codeId).first();
    expect(JSON.stringify(stored)).not.toContain(`"${code}"`);

    const verified = await verify(browser, codeId, code);
    expect(await verified.json()).toEqual<Verified>({ cycleId: cycle.id, existing: false });
    expect(verified.headers.get("Set-Cookie")).toMatch(/HttpOnly.*Secure.*SameSite=Lax/i);
    expect((await mine(browser)).pnm).toMatchObject({
      name: "Marcus Reed",
      email: "marcus@school.test",
      status: "registered",
    });
    expect(await ours("pending_registration")).toBe(0);
  });

  it("makes one PNM when the same person submits from two phones at once", async () => {
    const first = new Browser();
    const second = new Browser();
    const one = (await (await submit(first, cycle.token, { name: "First" })).json()) as CodeSent;
    const firstCode = await codeFor(services, "marcus@school.test");
    await resetSends();
    services.emails.length = 0;
    const two = (await (await submit(second, cycle.token, { name: "Second" })).json()) as CodeSent;
    const secondCode = await codeFor(services, "marcus@school.test");

    const results = await Promise.all([verify(first, one.codeId, firstCode), verify(second, two.codeId, secondCode)]);
    expect(results.map(({ status }) => status)).toEqual([200, 200]);
    expect(await pnmCount()).toBe(1);
    expect((await mine(first)).pnm.name).toBe((await mine(second)).pnm.name);
  });

  it("can't be used to take over or reveal someone else's registration", async () => {
    await register(services, cycle.token, { name: "Real Marcus" });
    await resetSends();
    const stranger = new Browser();
    const known = await submit(stranger, cycle.token, { name: "Impostor" });
    const unknown = await submit(new Browser(), cycle.token, { email: "new@school.test" });
    expect(known.status).toBe(unknown.status);
    const { codeId, ...rest } = (await known.json()) as CodeSent;
    expect(rest).toEqual({});
    expect((await verify(stranger, codeId, wrongFor(await codeFor(services, "marcus@school.test")))).status).toBe(400);

    // Even the real owner entering that code keeps what they first sent.
    const owner = new Browser();
    const verified = await verify(owner, codeId, await codeFor(services, "marcus@school.test"));
    expect(await verified.json()).toMatchObject({ existing: true });
    expect((await mine(owner)).pnm.name).toBe("Real Marcus");
  });

  it("stops guessing after five tries, even all at once", async () => {
    const browser = new Browser();
    const { codeId } = (await (await submit(browser, cycle.token)).json()) as CodeSent;
    const code = await codeFor(services, "marcus@school.test");
    await Promise.all(Array.from({ length: 12 }, () => verify(browser, codeId, wrongFor(code))));
    expect(await (await verify(browser, codeId, code)).json()).toMatchObject({ code: "code_expired" });
    const row = await env.DB.prepare("SELECT attempts FROM pnm_code WHERE id = ?").bind(codeId).first();
    expect(row).toEqual({ attempts: 5 });
  });

  it("sends a new code after a minute, at most five a day, and only the newest works", async () => {
    const browser = new Browser();
    const { codeId } = (await (await submit(browser, cycle.token)).json()) as CodeSent;
    const first = await codeFor(services, "marcus@school.test");
    const resend = () => browser.send("POST", `/api/codes/${codeId}/resend`);
    expect(await (await resend()).json()).toMatchObject({ code: "too_soon" });

    for (let sent = 1; sent < 5; sent++) {
      await env.DB.prepare("UPDATE send_count SET last_sent_at = 0").run();
      expect((await resend()).status).toBe(200);
    }
    await env.DB.prepare("UPDATE send_count SET last_sent_at = 0").run();
    expect(await (await resend()).json()).toMatchObject({ code: "too_many" });

    const newest = await codeFor(services, "marcus@school.test");
    if (newest !== first) expect((await verify(browser, codeId, first)).status).toBe(400);
    expect((await verify(browser, codeId, newest)).status).toBe(200);
  });

  it("refuses an expired code", async () => {
    const browser = new Browser();
    const { codeId } = (await (await submit(browser, cycle.token)).json()) as CodeSent;
    await env.DB.prepare("UPDATE pnm_code SET expires_at = 1").run();
    const response = await verify(browser, codeId, await codeFor(services, "marcus@school.test"));
    expect(await response.json()).toMatchObject({ code: "code_expired" });
  });

  it("says so when the email can't be sent", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    services.failEmail = true;
    const response = await submit(new Browser(), cycle.token);
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: "email_failed" });
    // It wasn't sent, so there's no wait before trying again.
    services.failEmail = false;
    expect((await submit(new Browser(), cycle.token)).status).toBe(201);
  });

  it("stops at the chapter's daily email cap", async () => {
    await submit(new Browser(), cycle.token, { email: "one@school.test" });
    await env.DB.prepare("UPDATE send_count SET sent = 90 WHERE scope LIKE 'chapter:%'").run();
    const response = await submit(new Browser(), cycle.token, { email: "two@school.test" });
    expect(await response.json()).toMatchObject({ code: "email_cap" });
  });

  it("closes at the deadline on the server, but honours a code already on its way", async () => {
    const browser = new Browser();
    const { codeId } = (await (await submit(browser, cycle.token)).json()) as CodeSent;
    await update(`deadline_at = ${Date.now() - 1000}`);
    expect(await (await submit(new Browser(), cycle.token, { email: "late@school.test" })).json()).toMatchObject({
      code: "closed",
    });
    expect((await verify(browser, codeId, await codeFor(services, "marcus@school.test"))).status).toBe(200);
  });

  it("doesn't let new codes stretch the deadline, or keep a code whose email failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const browser = new Browser();
    const { codeId } = (await (await submit(browser, cycle.token)).json()) as CodeSent;
    const code = await codeFor(services, "marcus@school.test");
    const resend = () => browser.send("POST", `/api/codes/${codeId}/resend`);

    await env.DB.prepare("UPDATE send_count SET last_sent_at = 0").run();
    services.failEmail = true;
    expect((await resend()).status).toBe(502);
    expect(await (await verify(browser, codeId, code)).json()).toMatchObject({ code: "code_expired" });

    services.failEmail = false;
    await update(`deadline_at = ${Date.now() - 11 * 60_000}`);
    expect(await (await resend()).json()).toMatchObject({ code: "closed" });
  });

  it("doesn't open early", async () => {
    await update(`opens_at = ${Date.now() + 1000 * 60}`);
    expect(await (await submit(new Browser(), cycle.token)).json()).toMatchObject({ code: "not_open" });
  });

  it("accepts the form someone was filling in when a chair changed it", async () => {
    const browser = new Browser();
    const { form } = (await (await browser.get(`/api/apply/${cycle.token}`)).json()) as PublicForm;
    const questions = [{ ...form.questions[0]!, id: "added", label: "New question" }, ...form.questions];
    const saved = await chair.send("PUT", `/api/chapters/${slug}/cycles/${cycle.id}/form`, {
      baseVersion: 1,
      questions,
    });
    expect(((await saved.json()) as CycleDetail).form.version).toBe(2);
    expect((await submit(browser, cycle.token, { formVersion: 1, answers: goodAnswers(form.questions) })).status).toBe(
      201,
    );
  });

  it("names each answer that needs fixing, before sending or storing anything", async () => {
    const response = await submit(new Browser(), cycle.token, { answers: { major: " ", source: "Made up" } });
    const body = (await response.json()) as { problems: Record<string, string> };
    expect(response.status).toBe(400);
    expect(Object.keys(body.problems).toSorted()).toEqual(["goals", "graduation", "major", "proud", "source", "talk"]);
    expect(services.emails).toEqual([]);
    expect(await ours("photo")).toBe(0);
  });

  it("checks what a photo really is, and its size", async () => {
    const html = new TextEncoder().encode("<script>alert(1)</script>");
    expect(await (await submit(new Browser(), cycle.token, { photo: html })).json()).toMatchObject({
      code: "bad_photo",
    });
    expect((await submit(new Browser(), cycle.token, { photo: null })).status).toBe(400);
    const huge = new Uint8Array(5_000_001);
    huge.set(JPEG);
    expect((await submit(new Browser(), cycle.token, { photo: huge })).status).toBe(413);
  });

  it("turns away a failed human check", async () => {
    services.human = false;
    expect(await (await submit(new Browser(), cycle.token)).json()).toMatchObject({ code: "bot_check" });
    expect(services.emails).toEqual([]);
  });
});

describe("coming back", () => {
  const ask = (browser: Browser, email: string) =>
    browser.send("POST", `/api/pnm/${cycle.id}/code`, { email, turnstile: "token" });

  it("signs a PNM in on another device", async () => {
    await register(services, cycle.token);
    await resetSends();
    services.emails.length = 0;
    const laptop = new Browser();
    const { codeId } = (await (await ask(laptop, "marcus@school.test")).json()) as CodeSent;
    expect((await verify(laptop, codeId, await codeFor(services, "marcus@school.test"))).status).toBe(200);
    expect((await mine(laptop)).pnm.name).toBe("Marcus Reed");
  });

  it("answers the same for an email that isn't registered, and sends it nothing", async () => {
    await register(services, cycle.token);
    await resetSends();
    services.emails.length = 0;
    const known = await ask(new Browser(), "marcus@school.test");
    const unknown = await ask(new Browser(), "nobody@school.test");
    expect(unknown.status).toBe(known.status);
    expect(Object.keys((await unknown.json()) as CodeSent)).toEqual(["codeId"]);
    await codeFor(services, "marcus@school.test");
    expect(services.emails.map(({ to }) => to)).toEqual(["marcus@school.test"]);
    // Asking again too soon also looks the same.
    expect((await ask(new Browser(), "nobody@school.test")).status).toBe(429);
    expect((await ask(new Browser(), "marcus@school.test")).status).toBe(429);
  });

  it("edits until the deadline, and withdraws at any time", async () => {
    const browser = await register(services, cycle.token);
    const before = await mine(browser);
    const body = { name: "Marcus R.", preferredName: "Marc", answers: before.pnm.answers, formVersion: 1 };
    const edit = (photo: Uint8Array | null) => upload(browser, "PUT", `/api/pnm/${cycle.id}`, body, photo);
    expect((await edit(JPEG)).status).toBe(200);
    const after = await mine(browser);
    expect(after.pnm).toMatchObject({ name: "Marcus R.", preferredName: "Marc" });
    expect(after.pnm.photoUrl).not.toBe(before.pnm.photoUrl);
    expect(await files()).toBe(1);
    const photo = await browser.get(after.pnm.photoUrl!);
    expect(new Uint8Array(await photo.arrayBuffer())).toEqual(JPEG);

    await update(`deadline_at = ${Date.now() - 1000}`);
    expect((await edit(null)).status).toBe(403);
    const status = (withdrawn: boolean) => browser.send("POST", `/api/pnm/${cycle.id}/status`, { withdrawn });
    expect((await status(true)).status).toBe(200);
    expect((await mine(browser)).pnm.status).toBe("withdrawn");
    expect((await status(false)).status).toBe(403);
  });

  it("keeps answers to a question a chair later removed", async () => {
    const browser = await register(services, cycle.token);
    const { form, pnm } = await mine(browser);
    const questions = form.questions.filter(({ id }) => id !== "talk");
    await chair.send("PUT", `/api/chapters/${slug}/cycles/${cycle.id}/form`, { baseVersion: 1, questions });
    expect((await mine(browser)).answered.map(({ id }) => id)).toContain("talk");

    const body = { name: "Fixed", preferredName: "", answers: pnm.answers, formVersion: 2 };
    expect((await upload(browser, "PUT", `/api/pnm/${cycle.id}`, body, null)).status).toBe(200);
    expect((await mine(browser)).pnm).toMatchObject({ name: "Fixed", answers: { talk: "answer to talk" } });
  });

  it("ends every PNM sign-in when the cycle closes", async () => {
    const browser = await register(services, cycle.token);
    await update("closed_at = 1");
    expect((await browser.get(`/api/pnm/${cycle.id}`)).status).toBe(401);
  });
});

describe("codes for coming back", () => {
  const ask = (email: string) => new Browser().send("POST", `/api/pnm/${cycle.id}/code`, { email, turnstile: "token" });
  const sentToday = async () =>
    (await env.DB.prepare("SELECT sent FROM send_count WHERE scope LIKE 'chapter:%'").first<{ sent: number }>())
      ?.sent ?? 0;

  beforeEach(async () => {
    await register(services, cycle.token, { email: "ana@school.test" });
    await resetSends();
    services.emails.length = 0;
  });

  it("counts the emails that go out, and only those", async () => {
    const strangers = await ask("stranger@school.test");
    expect((await ask("ana@school.test")).status).toBe(strangers.status);
    await codeFor(services, "ana@school.test");
    expect(await sentToday()).toBe(1);

    await resetSends();
    services.failEmail = true;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await ask("ana@school.test");
    await vi.waitFor(() => expect(logged).toHaveBeenCalled());
    expect(await sentToday()).toBe(0);
  });

  it("sends nothing past the day's limit, and doesn't say so", async () => {
    await ask("ana@school.test");
    await codeFor(services, "ana@school.test");
    await env.DB.prepare("UPDATE send_count SET sent = 1000, last_sent_at = 0 WHERE scope LIKE 'chapter:%'").run();
    await env.DB.prepare("DELETE FROM send_count WHERE scope NOT LIKE 'chapter:%'").run();
    services.emails.length = 0;
    expect((await ask("ana@school.test")).status).toBe(201);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(services.emails).toEqual([]);
  });
});

describe("daily cleanup", () => {
  it("erases submissions nobody confirmed after a week, with their photos, and keeps real ones", async () => {
    await register(services, cycle.token, { email: "real@school.test" });
    await submit(new Browser(), cycle.token, { email: "ghost@school.test" });
    expect(await files()).toBe(2);

    await cleanUp(env, Date.now() + 6 * DAY_MS);
    expect(await ours("pending_registration")).toBe(1);

    await cleanUp(env, Date.now() + 8 * DAY_MS);
    await cleanUp(env, Date.now() + 8 * DAY_MS);
    expect(await ours("pending_registration")).toBe(0);
    expect(await ours("photo")).toBe(1);
    expect(await files()).toBe(1);
    expect(await pnmCount()).toBe(1);
  });

  it("erases registrations within a year of the deadline, but not because of a mistyped deadline", async () => {
    await register(services, cycle.token);
    await update(`opens_at = 1, deadline_at = ${Date.now() - 500 * DAY_MS}`);
    await cleanUp(env);
    expect(await pnmCount()).toBe(1);

    await cleanUp(env, Date.now() + 361 * DAY_MS);
    expect(await pnmCount()).toBe(0);
    expect(await ours("person")).toBe(0);
    expect(await ours("photo")).toBe(0);
    expect(await files()).toBe(0);
  });
});
