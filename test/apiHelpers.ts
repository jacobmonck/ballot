import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { vi } from "vitest";
import type { ChairEvent, ChapterRole, CodeSent, CycleDetail, PublicForm } from "../src/shared/api";
import type { Question } from "../src/shared/registration";
import { sha256 } from "../src/worker/crypto";

export const SITE = "https://voting.test";
const DAY_MS = 86_400_000;

export interface SentEmail {
  to: string;
  subject: string;
  text: string;
}

// Stands in for Mailpit and Turnstile. `failEmail` makes the provider refuse.
export function fakeServices() {
  const state = { emails: [] as SentEmail[], failEmail: false, human: true };

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("turnstile")) return Response.json({ success: state.human });
    if (!url.startsWith("http://mailpit.test")) throw new Error(`Unexpected request to ${url}`);
    if (state.failEmail) return new Response("no", { status: 500 });

    const body = JSON.parse(init!.body as string) as { To: { Email: string }[]; Subject: string; Text: string };
    state.emails.push({ to: body.To[0]!.Email, subject: body.Subject, text: body.Text });
    return Response.json({ ID: "1" });
  });
  return state;
}

export type Services = ReturnType<typeof fakeServices>;

// The newest code sent to an address. Some are sent after the response, so this waits for one.
export async function codeFor(services: Services, email: string): Promise<string> {
  return vi.waitFor(
    () => {
      const sent = services.emails.findLast(({ to }) => to === email);
      if (!sent) throw new Error(`no email to ${email}`);
      return /\b\d{6}\b/.exec(sent.text)![0];
    },
    { timeout: 2_000 },
  );
}

// A browser: keeps cookies, honours their paths, and sends Origin.
export class Browser {
  private cookies = new Map<string, { value: string; path: string }>();
  // Its own network, so tests don't share rate limits.
  constructor(private ip = `2001:db8:${crypto.randomUUID().slice(0, 4)}:${crypto.randomUUID().slice(0, 4)}::1`) {}

  async fetch(path: string, init: RequestInit & { json?: unknown } = {}): Promise<Response> {
    const { json, ...rest } = init;
    const headers = new Headers(rest.headers);
    if (!headers.has("Origin")) headers.set("Origin", SITE);
    headers.set("CF-Connecting-IP", this.ip);
    const cookie = [...this.cookies]
      .filter(([, { path: scope }]) => path.startsWith(scope))
      .map(([name, { value }]) => `${name}=${value}`);
    if (cookie.length > 0) headers.set("Cookie", cookie.join("; "));
    if (json !== undefined) headers.set("Content-Type", "application/json");

    const response = await SELF.fetch(`${SITE}${path}`, {
      ...rest,
      headers,
      ...(json !== undefined && { body: JSON.stringify(json) }),
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const at = pair!.indexOf("=");
      const scope = /path=([^;]+)/i.exec(line)?.[1] ?? "/";
      if (/max-age=0/i.test(line)) this.cookies.delete(pair!.slice(0, at));
      else this.cookies.set(pair!.slice(0, at), { value: pair!.slice(at + 1), path: scope });
    }
    return response;
  }

  get(path: string) {
    return this.fetch(path);
  }

  send(method: string, path: string, json: unknown = {}) {
    return this.fetch(path, { method, json });
  }
}

export async function createChapter(slug: string, name = slug.toUpperCase()) {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO chapter (id, slug, name, member_word, time_zone, contact_name, contact_email, created_at)
     VALUES (?, ?, ?, 'brother', 'America/New_York', 'Sam Lee', 'sam@school.test', ?)`,
  )
    .bind(id, slug, name, Date.now())
    .run();
  return { id, slug };
}

export async function invite(chapterId: string, email: string, roles: ChapterRole[], expiresAt = Date.now() + DAY_MS) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO invitation (id, chapter_id, email, name, roles, token_hash, created_at, expires_at)
     VALUES (?, ?, ?, 'New Person', ?, ?, ?, ?)`,
  )
    .bind(crypto.randomUUID(), chapterId, email, JSON.stringify(roles), await sha256(token), Date.now(), expiresAt)
    .run();
  return token;
}

export async function signIn(services: Services, email: string, browser = new Browser()): Promise<Browser> {
  services.emails.length = 0;
  // Lets the same address ask again at once, which a real person can't.
  await env.DB.prepare("DELETE FROM send_count").run();
  await browser.send("POST", "/api/auth/code", { email });
  const response = await browser.send("POST", "/api/auth/sign-in/email-otp", {
    email,
    otp: await codeFor(services, email),
  });
  if (!response.ok) throw new Error(`sign-in failed: ${response.status} ${await response.text()}`);
  return browser;
}

// Someone signed in and belonging to the chapter with these roles.
export async function member(services: Services, chapter: { id: string; slug: string }, roles: ChapterRole[]) {
  const email = `${crypto.randomUUID().slice(0, 8)}@school.test`;
  const token = await invite(chapter.id, email, roles);
  const browser = await signIn(services, email);
  const response = await browser.send("POST", "/api/invitations/accept", { token });
  if (!response.ok) throw new Error(`accept failed: ${response.status}`);
  return Object.assign(browser, { email });
}

export async function openCycle(chair: Browser, slug: string, times: { opensAt?: number; deadlineAt?: number } = {}) {
  const response = await chair.send("POST", `/api/chapters/${slug}/cycles`, {
    name: "Spring 2027",
    opensAt: times.opensAt ?? Date.now() - DAY_MS,
    deadlineAt: times.deadlineAt ?? Date.now() + DAY_MS,
  });
  const detail = (await response.json()) as CycleDetail;
  return { id: detail.cycle.id, token: detail.cycle.applyUrl.split("/").at(-1)!, detail };
}

const MINUTE_MS = 60_000;

// An event under way, unless told otherwise.
export async function addEvent(
  chair: Browser,
  slug: string,
  cycleId: string,
  times: { startsAt?: number; endsAt?: number; title?: string } = {},
) {
  const startsAt = times.startsAt ?? Date.now() - 10 * MINUTE_MS;
  const response = await chair.send("POST", `/api/chapters/${slug}/cycles/${cycleId}/events`, {
    title: times.title ?? "Meet the Brothers",
    place: "Union 204",
    description: "",
    startsAt,
    endsAt: times.endsAt ?? startsAt + 120 * MINUTE_MS,
  });
  const event = (await response.json()) as ChairEvent;
  if (!response.ok) throw new Error(`event failed: ${response.status} ${JSON.stringify(event)}`);
  return { ...event, token: event.checkInUrl.split("/").at(-1)! };
}

export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

export function goodAnswers(questions: Question[]): Record<string, string> {
  return Object.fromEntries(
    questions.map(({ id, type, options }) => [id, type === "choice" ? options[0]! : `answer to ${id}`]),
  );
}

export interface Submission {
  name?: string;
  email?: string;
  answers?: Record<string, string>;
  formVersion?: number;
  photo?: Uint8Array | null;
}

// Sends multipart with a length, as browsers do.
export async function upload(browser: Browser, method: string, path: string, data: unknown, photo: Uint8Array | null) {
  const form = new FormData();
  form.set("data", JSON.stringify(data));
  if (photo) form.set("photo", new File([photo as Uint8Array<ArrayBuffer>], "me.jpg", { type: "image/jpeg" }));
  const encoded = new Response(form);
  const body = await encoded.arrayBuffer();
  return browser.fetch(path, {
    method,
    body,
    headers: { "Content-Type": encoded.headers.get("Content-Type")!, "Content-Length": String(body.byteLength) },
  });
}

export const submit = (browser: Browser, token: string, submission?: Submission) =>
  sendForm(browser, `/api/apply/${token}`, `/api/apply/${token}`, submission);

// Signs up with the code by the door.
export const submitAtEvent = (browser: Browser, token: string, submission?: Submission) =>
  sendForm(browser, `/api/events/${token}`, `/api/events/${token}/register`, submission);

async function sendForm(browser: Browser, page: string, path: string, submission: Submission = {}) {
  const { form } = (await (await browser.get(page)).json()) as { form: PublicForm["form"] | null };
  return upload(
    browser,
    "POST",
    path,
    {
      name: submission.name ?? "Marcus Reed",
      preferredName: "",
      email: submission.email ?? "marcus@school.test",
      // An event outside its hours gives no form.
      answers: submission.answers ?? goodAnswers(form?.questions ?? []),
      formVersion: submission.formVersion ?? form?.version ?? 1,
      turnstile: "token",
    },
    submission.photo === undefined ? JPEG : submission.photo,
  );
}

// Registers from start to finish, and returns the signed-in browser.
export async function register(services: Services, token: string, submission: Submission = {}) {
  const browser = new Browser();
  const email = submission.email ?? "marcus@school.test";
  const response = await submit(browser, token, submission);
  const { codeId } = (await response.json()) as CodeSent;
  const verified = await browser.send("POST", `/api/codes/${codeId}/verify`, { code: await codeFor(services, email) });
  if (!verified.ok) throw new Error(`verify failed: ${verified.status} ${await verified.text()}`);
  return browser;
}

export async function count(table: string): Promise<number> {
  return (await env.DB.prepare(`SELECT COUNT(*) AS count FROM ${table}`).first<{ count: number }>())!.count;
}
