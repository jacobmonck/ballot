import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { type MemberEnv, requireChair, requireHelper, requireMember } from "./auth/guards";
import { account } from "./chapters/account";
import { HttpError, notFound } from "./http";
import { isTrustedOrigin } from "./origins";
import { chapterEvents } from "./recruitment/attendance";
import { codes } from "./recruitment/codes";
import { cycles } from "./recruitment/cycles";
import { cycleEvents } from "./recruitment/events";
import { chapterPhoto, pnms } from "./recruitment/pnms";
import { apply, mine, publicEvents } from "./recruitment/register";
import { rooms } from "./recruitment/roomCopies";

// Routes with accounts and a database. Standalone rooms stay in index.ts and never come through here.
const APP_ROUTES = /^\/api\/(auth|me|invitations|chapters|apply|events|codes|pnm)(\/|$)/;

export const isAppRoute = (pathname: string) => APP_ROUTES.test(pathname);

// A wide limit per address, since a whole event can share one wifi network. The limits per email do the real work.
const limitPublic = createMiddleware(async (c, next) => {
  const key = c.req.header("CF-Connecting-IP");
  if (c.req.method !== "GET" && key && !(await env.PUBLIC_FORM_LIMIT.limit({ key })).success) {
    throw new HttpError(429, "busy", "Too many requests from this network. Wait a minute.");
  }
  await next();
});

export const app = new Hono<MemberEnv>().basePath("/api");

app.use(async (c, next) => {
  // Cookies travel with requests other sites start, so anything that changes data must come from our own pages.
  if (c.req.method !== "GET" && !isTrustedOrigin(c.req.raw)) {
    throw new HttpError(403, "bad_origin", "That request didn't come from Ballot.");
  }
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
});

for (const path of ["/auth/*", "/apply/*", "/events/*", "/codes/*", "/pnm/*"]) app.use(path, limitPublic);

app.route("/", account);
app.route("/apply", apply);
app.route("/events", publicEvents);
app.route("/codes", codes);
app.route("/pnm", mine);

// Recruitment data. Everything under a chapter goes through two guards: membership, then role.
app.use("/chapters/:chapter/cycles/*", requireMember, requireChair);
app.use("/chapters/:chapter/photos/*", requireMember, requireHelper);
app.use("/chapters/:chapter/events/*", requireMember, requireHelper);
app.route("/chapters/:chapter/cycles", cycles);
app.route("/chapters/:chapter/cycles/:cycle/pnms", pnms);
app.route("/chapters/:chapter/cycles/:cycle/events", cycleEvents);
app.route("/chapters/:chapter/cycles/:cycle/rooms", rooms);
app.route("/chapters/:chapter/events", chapterEvents);
app.get("/chapters/:chapter/photos/:photo", (c) => chapterPhoto(c.get("member"), c.req.param("photo")));

app.notFound((c) => c.json(notFound().body(), 404));

app.onError((error, c) => {
  if (error instanceof HttpError) return c.json(error.body(), error.status);
  console.error("Request failed", c.req.method, error.name, error.message);
  return c.json({ error: "Something went wrong. Try that again.", code: "server_error" }, 500);
});
