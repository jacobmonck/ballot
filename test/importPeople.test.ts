import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventSignUp, ImportSummary, PnmRow } from "../src/shared/api";
import { buildPeople, guessImportColumn } from "../src/shared/importPeople";
import { type Question, startingQuestions } from "../src/shared/registration";
import {
  addEvent,
  Browser,
  codeFor,
  count,
  createChapter,
  fakeServices,
  JPEG,
  member,
  openCycle,
  register,
  type Services,
  submit,
} from "./apiHelpers";

const questions = startingQuestions("Phi Test");
const major = `question:${questions[0]!.id}` as const;

describe("reading a CSV of people", () => {
  it("guesses what each column holds", () => {
    const guess = (header: string) => guessImportColumn(header, questions);
    expect(guess(`  ${questions[0]!.label.toUpperCase()} `)).toBe(major);
    expect(guess("Email Address")).toBe("email");
    expect(guess("First Name")).toBe("name");
    expect(guess("Headshot Photo")).toBe("photo");
    expect(guess("Favorite color")).toBe("ignore");
    expect(guess("Timestamp")).toBe("ignore");
  });

  it("keeps the last row when someone answered twice with the same email", () => {
    const { people, repeated } = buildPeople(
      [
        ["First", "Last", "Email", "Major"],
        ["Sam", "Lee", "Sam@School.edu", "Math"],
        ["Ana", "Cruz", "ana@school.edu", "Art"],
        ["Samuel", "Lee", "sam@school.edu ", "Physics"],
      ],
      ["name", "name", "email", major],
    );
    expect(repeated).toBe(1);
    expect(people).toEqual([
      { name: "Samuel Lee", email: "sam@school.edu", photoUrl: null, answers: { [questions[0]!.id]: "Physics" } },
      { name: "Ana Cruz", email: "ana@school.edu", photoUrl: null, answers: { [questions[0]!.id]: "Art" } },
    ]);
  });

  it("says which rows can't be used, and why", () => {
    const { people, unusable } = buildPeople(
      [
        ["Name", "Email", "Major"],
        ["", "a@school.edu", ""],
        ["No Email", "", ""],
        ["Bad Email", "nope", ""],
        ["x".repeat(81), "b@school.edu", ""],
        ["Long", "c@school.edu", "x".repeat(3_001)],
        ["Fine", "d@school.edu", ""],
      ],
      ["name", "email", major],
    );
    expect(people.map(({ name }) => name)).toEqual(["Fine"]);
    expect(unusable).toEqual([
      { row: 2, reason: "No name" },
      { row: 3, reason: "No email" },
      { row: 4, reason: "That email isn't valid" },
      { row: 5, reason: "The name is too long" },
      { row: 6, reason: "An answer is too long" },
    ]);
  });
});

describe("importing people", () => {
  let services: Services;
  let slug: string;
  let chair: Browser;
  let cycle: Awaited<ReturnType<typeof openCycle>>;
  let path: string;

  beforeEach(async () => {
    services = fakeServices();
    slug = `i-${crypto.randomUUID().slice(0, 8)}`;
    chair = await member(services, await createChapter(slug), ["chair"]);
    cycle = await openCycle(chair, slug);
    path = `/api/chapters/${slug}/cycles/${cycle.id}/pnms`;
    services.emails.length = 0;
    await env.DB.prepare("DELETE FROM send_count").run();
  });
  afterEach(() => vi.restoreAllMocks());

  const choice = () => cycle.detail.form.questions.find(({ type }) => type === "choice") as Question;
  const sam = { email: "sam@school.test", name: "Sam Lee", answers: {} as Record<string, string> };
  const send = (people: unknown[], preview = false) => chair.send("POST", `${path}/import`, { preview, people });
  const summary = async (response: Response) => (await response.json()) as ImportSummary;
  const people = async () => (await (await chair.get(path)).json()) as PnmRow[];
  const stored = () => count(`pnm WHERE cycle_id = '${cycle.id}'`);

  it("previews without saving, then saves people as imported and emails nobody", async () => {
    const answers = { [choice().id]: "A poster we forgot about" };
    const preview = await summary(await send([{ ...sam, answers }], true));
    expect(preview).toEqual({
      added: 1,
      existing: 0,
      people: [{ email: sam.email, pnmId: null, needsPhoto: true }],
    });
    expect(await stored()).toBe(0);

    const saved = await summary(await send([{ ...sam, answers }]));
    expect(saved).toMatchObject({ added: 1, existing: 0, people: [{ email: sam.email, needsPhoto: true }] });
    expect(await people()).toMatchObject([
      { id: saved.people[0]!.pnmId, name: "Sam Lee", imported: true, unconfirmed: true },
    ]);
    const detail = await (await chair.get(`${path}/${saved.people[0]!.pnmId}`)).text();
    expect(detail).toContain("A poster we forgot about");
    expect(services.emails).toEqual([]);
    expect(await count(`audit_log WHERE action = 'pnm.import' AND target_id = '${cycle.id}:1'`)).toBe(1);
  });

  it("changes nobody who is already there", async () => {
    await register(services, cycle.token, { email: "marcus@school.test", name: "Marcus Reed" });
    const everyone = [sam, { ...sam, email: "marcus@school.test", name: "Wrong Name" }];
    expect(await summary(await send(everyone))).toMatchObject({ added: 1, existing: 1 });
    expect(await summary(await send(everyone))).toMatchObject({ added: 0, existing: 2 });
    expect((await people()).map(({ name }) => name)).toEqual(["Marcus Reed", "Sam Lee"]);
  });

  it("saves everyone or nobody, 500 at most", async () => {
    expect((await send([sam, { ...sam, email: "nope" }])).status).toBe(400);
    const crowd = Array.from({ length: 501 }, (_, index) => ({ ...sam, email: `p${index}@school.test` }));
    expect((await send(crowd)).status).toBe(400);
    expect(await stored()).toBe(0);
    expect((await send([{ ...sam, answers: { nonsense: "x" } }])).status).toBe(400);
    expect(await summary(await send(crowd.slice(1)))).toMatchObject({ added: 500 });
    expect(await stored()).toBe(500);
  });

  it("takes someone's own registration over the imported one, and keeps their attendance", async () => {
    const { pnmId } = (await summary(await send([sam]))).people[0]!;
    const event = await addEvent(chair, slug, cycle.id);
    await chair.send("PUT", `/api/chapters/${slug}/events/${event.id}/attendance/${pnmId}`);

    const browser = new Browser();
    const { codeId } = (await (
      await submit(browser, cycle.token, { ...sam, answers: undefined, name: "Samuel Lee" })
    ).json()) as EventSignUp;
    await browser.send("POST", `/api/codes/${codeId}/verify`, { code: await codeFor(services, sam.email) });
    expect(await people()).toMatchObject([
      { id: pnmId, name: "Samuel Lee", imported: false, unconfirmed: false, events: 1 },
    ]);
  });

  it("lets an imported person sign in with their email, which confirms it", async () => {
    await send([sam]);
    const browser = new Browser();
    const asked = await browser.send("POST", `/api/pnm/${cycle.id}/code`, { email: sam.email, turnstile: "token" });
    const { codeId } = (await asked.json()) as EventSignUp;
    const code = await codeFor(services, sam.email);
    expect((await browser.send("POST", `/api/codes/${codeId}/verify`, { code })).status).toBe(200);
    expect((await browser.get(`/api/pnm/${cycle.id}`)).status).toBe(200);
    expect(await people()).toMatchObject([{ imported: true, unconfirmed: false }]);
  });

  it("copies a Drive photo once, and fetches nothing else", async () => {
    const { pnmId } = (await summary(await send([sam]))).people[0]!;
    const drive = "https://drive.google.com/thumbnail?id=abc123&sz=w800";
    const others = vi.mocked(globalThis.fetch).getMockImplementation()!;
    let fetched = 0;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      if (input !== drive) return others(input, init);
      fetched++;
      return new Response(JPEG, { headers: { "Content-Type": "image/jpeg" } });
    });

    const photo = (url: string) => chair.send("POST", `${path}/${pnmId}/photo`, { url });
    expect((await photo("https://evil.test/photo.jpg")).status).toBe(400);
    expect(await (await photo(drive)).json()).toEqual({ status: "saved" });
    const [first] = await people();
    expect(new Uint8Array(await (await chair.get(first!.photoUrl!)).arrayBuffer())).toEqual(JPEG);

    expect(await (await photo(drive)).json()).toEqual({ status: "saved" });
    expect((await people())[0]!.photoUrl).toBe(first!.photoUrl);
    expect(fetched).toBe(1);
    expect(await summary(await send([sam]))).toMatchObject({ people: [{ needsPhoto: false }] });
  });

  it("reports a private Drive photo instead of saving a sign-in page", async () => {
    const { pnmId } = (await summary(await send([sam]))).people[0]!;
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response("<html>", { headers: { "Content-Type": "text/html" } }));
    const url = "https://drive.google.com/thumbnail?id=abc123&sz=w800";
    const response = await chair.send("POST", `${path}/${pnmId}/photo`, { url });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ status: "not_shared" });
  });
});
