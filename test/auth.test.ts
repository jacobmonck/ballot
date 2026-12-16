import { env } from "cloudflare:workers";
import { getMigrations } from "better-auth/db/migration";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "../src/shared/api";
import { auth } from "../src/worker/auth/auth";
import {
  Browser,
  codeFor,
  count,
  createChapter,
  fakeServices,
  invite,
  member,
  type Services,
  signIn,
} from "./apiHelpers";

let services: Services;
beforeEach(() => {
  services = fakeServices();
});
afterEach(() => vi.restoreAllMocks());

const askForCode = (browser: Browser, email: string) => browser.send("POST", "/api/auth/code", { email });

describe("database", () => {
  it("has every table and column Better Auth expects, so an upgrade can't drift from migrations/", async () => {
    const { toBeCreated, toBeAdded } = await getMigrations(auth().options);
    expect(toBeCreated).toEqual([]);
    expect(toBeAdded).toEqual([]);
  });
});

describe("sign-in", () => {
  it("gives an unknown email the same answer and sends nothing", async () => {
    const chapter = await createChapter("same-answer");
    const known = await member(services, chapter, ["chair"]);
    services.emails.length = 0;
    await env.DB.prepare("DELETE FROM send_count").run();

    const forKnown = await askForCode(new Browser(), known.email);
    const forStranger = await askForCode(new Browser(), "stranger@school.test");
    expect(forStranger.status).toBe(forKnown.status);
    expect(await forStranger.json()).toEqual(await forKnown.json());

    await codeFor(services, known.email);
    expect(services.emails.map(({ to }) => to)).toEqual([known.email]);
  });

  it("never creates an account for someone who wasn't invited", async () => {
    const before = await count('"user"');
    const otp = await auth().api.createVerificationOTP({ body: { email: "nobody@school.test", type: "sign-in" } });
    const response = await new Browser().send("POST", "/api/auth/sign-in/email-otp", {
      email: "nobody@school.test",
      otp,
    });
    expect(response.ok).toBe(false);
    expect(await count('"user"')).toBe(before);
  });

  it("stores codes hashed, and stops after five wrong tries even when the sixth is right", async () => {
    const chapter = await createChapter("guesses");
    await invite(chapter.id, "guess@school.test", ["chair"]);
    await askForCode(new Browser(), "guess@school.test");
    const otp = await codeFor(services, "guess@school.test");

    const row = await env.DB.prepare(
      "SELECT value FROM verification WHERE identifier LIKE '%guess@school.test'",
    ).first();
    expect(JSON.stringify(row)).not.toContain(otp);

    const wrong = otp === "000000" ? "111111" : "000000";
    const attempt = (code: string) =>
      new Browser().send("POST", "/api/auth/sign-in/email-otp", { email: "guess@school.test", otp: code });
    for (let tries = 0; tries < 5; tries++) expect((await attempt(wrong)).ok).toBe(false);
    expect((await attempt(otp)).ok).toBe(false);
  });

  it("doesn't hand out new guesses, or replace a working code, when it can't send another email", async () => {
    const chapter = await createChapter("limits");
    await invite(chapter.id, "limits@school.test", ["chair"]);
    await askForCode(new Browser(), "limits@school.test");
    const otp = await codeFor(services, "limits@school.test");
    const codeRow = () =>
      env.DB.prepare("SELECT * FROM verification WHERE identifier LIKE '%limits@school.test'").first();
    const before = await codeRow();

    // Too soon for anyone, and then over the day's limit.
    await askForCode(new Browser(), "limits@school.test");
    await env.DB.prepare("UPDATE send_count SET sent = 10, last_sent_at = 0").run();
    await askForCode(new Browser(), "limits@school.test");
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(services.emails).toHaveLength(1);
    expect(await codeRow()).toEqual(before);
    const response = await new Browser().send("POST", "/api/auth/sign-in/email-otp", {
      email: "limits@school.test",
      otp,
    });
    expect(response.status).toBe(200);
  });

  it("leaves codes for the real person after a stranger uses up their own network's share", async () => {
    const chapter = await createChapter("share");
    await invite(chapter.id, "share@school.test", ["chair"]);
    const stranger = new Browser();
    for (let asked = 0; asked < 8; asked++) {
      await askForCode(stranger, "share@school.test");
      await new Promise((resolve) => setTimeout(resolve, 60));
      await env.DB.prepare("UPDATE send_count SET last_sent_at = 0").run();
    }
    expect(services.emails).toHaveLength(5);
    await askForCode(new Browser(), "share@school.test");
    await vi.waitFor(() => expect(services.emails).toHaveLength(6));
  });

  it("counts every IPv6 address in one network together", async () => {
    const chapter = await createChapter("rotate");
    await invite(chapter.id, "rotate@school.test", ["chair"]);
    const addresses = ["2001:db8:5:6::1", "2001:DB8:5:6:a:b:c:d", "2001:0db8:0005:0006::2", "2001:db8:5:6:7::"];
    for (let asked = 0; asked < 8; asked++) {
      await askForCode(new Browser(addresses[asked % addresses.length]), "rotate@school.test");
      await new Promise((resolve) => setTimeout(resolve, 60));
      await env.DB.prepare("UPDATE send_count SET last_sent_at = 0").run();
    }
    expect(services.emails).toHaveLength(5);
    await askForCode(new Browser("2001:db8:5:7::1"), "rotate@school.test");
    await vi.waitFor(() => expect(services.emails).toHaveLength(6));
  });

  it("ends a sign-in as soon as it is revoked", async () => {
    const chair = await member(services, await createChapter("revoke"), ["chair"]);
    expect((await chair.get("/api/me")).status).toBe(200);
    await env.DB.prepare('DELETE FROM "session"').run();
    expect((await chair.get("/api/me")).status).toBe(401);
  });

  it("signs out", async () => {
    const chair = await member(services, await createChapter("sign-out"), ["chair"]);
    expect((await chair.send("POST", "/api/auth/sign-out")).status).toBe(200);
    expect((await chair.get("/api/me")).status).toBe(401);
  });

  it("hides the Better Auth endpoints the app doesn't use", async () => {
    const browser = new Browser();
    for (const path of [
      "/api/auth/email-otp/send-verification-otp",
      "/api/auth/sign-up/email",
      "/api/auth/email-otp/reset-password",
      "/api/auth/update-user",
    ]) {
      expect((await browser.send("POST", path)).status).toBe(404);
    }
    expect((await browser.get("/api/auth/list-sessions")).status).toBe(404);
  });

  it("refuses changes from another site or with no Origin", async () => {
    const chair = await member(services, await createChapter("origin"), ["chair"]);
    const post = (origin: string) =>
      chair.fetch("/api/chapters/origin/cycles", { method: "POST", json: {}, headers: { Origin: origin } });
    expect(await (await post("https://evil.test")).json()).toMatchObject({ code: "bad_origin" });
    expect(await (await post("")).json()).toMatchObject({ code: "bad_origin" });
  });
});

describe("invitations", () => {
  it("gives its roles once, and only to the invited email", async () => {
    const chapter = await createChapter("invited");
    const token = await invite(chapter.id, "right@school.test", ["admin", "chair"]);
    const wrongPerson = await member(services, await createChapter("elsewhere"), ["chair"]);
    expect((await wrongPerson.send("POST", "/api/invitations/accept", { token })).status).toBe(404);

    const right = await signIn(services, "right@school.test");
    expect(await (await right.send("POST", "/api/invitations/accept", { token })).json()).toEqual({ slug: "invited" });
    const me = (await (await right.get("/api/me")).json()) as Me;
    expect(me.chapters).toEqual([
      { slug: "invited", name: "INVITED", roles: expect.arrayContaining(["admin", "chair"]) },
    ]);

    expect((await right.send("POST", "/api/invitations/accept", { token })).status).toBe(404);
  });

  it("creates one membership when accepted twice at once", async () => {
    const chapter = await createChapter("twice");
    const token = await invite(chapter.id, "twice@school.test", ["chair"]);
    const browser = await signIn(services, "twice@school.test");
    const accept = () => browser.send("POST", "/api/invitations/accept", { token });
    const statuses = (await Promise.all([accept(), accept()])).map(({ status }) => status);
    expect(statuses.toSorted()).toEqual([200, 404]);
    const row = await env.DB.prepare("SELECT COUNT(*) AS count FROM membership WHERE chapter_id = ?")
      .bind(chapter.id)
      .first();
    expect(row).toEqual({ count: 1 });
  });

  it("refuses an expired invitation", async () => {
    const chapter = await createChapter("expired");
    const live = await invite(chapter.id, "late@school.test", ["chair"]);
    const browser = await signIn(services, "late@school.test");
    await env.DB.prepare("UPDATE invitation SET expires_at = 1 WHERE email = 'late@school.test'").run();
    expect((await browser.send("POST", "/api/invitations/accept", { token: live })).status).toBe(404);
  });

  it("brings back a member who had left", async () => {
    const chapter = await createChapter("return");
    const person = await member(services, chapter, ["chair"]);
    await env.DB.prepare("UPDATE membership SET status = 'inactive' WHERE chapter_id = ?").bind(chapter.id).run();
    expect((await person.get("/api/chapters/return")).status).toBe(404);

    const token = await invite(chapter.id, person.email, ["helper"]);
    expect((await person.send("POST", "/api/invitations/accept", { token })).status).toBe(200);
    // Only the new roles, not the ones they had before.
    expect(await (await person.get("/api/chapters/return")).json()).toMatchObject({ roles: ["helper"] });
  });
});
