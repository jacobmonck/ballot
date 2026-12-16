import { runDurableObjectAlarm } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CycleDetail, PnmRow, RoomCopy, RoomStarted } from "../src/shared/api";
import { VotingRoom } from "../src/worker/room";
import { cleanUp } from "../src/worker/scheduled";
import {
  type Browser,
  count,
  createChapter,
  fakeServices,
  goodAnswers,
  JPEG,
  member,
  openCycle,
  register,
  type Services,
} from "./apiHelpers";
import { fakePnms, joinBrother, joinHost } from "./helpers";

const DAY_MS = 86_400_000;
let services: Services;
let slug: string;
let chair: Browser;
let cycle: Awaited<ReturnType<typeof openCycle>>;
let path: string;

beforeEach(async () => {
  services = fakeServices();
  slug = `r-${crypto.randomUUID().slice(0, 8)}`;
  chair = await member(services, await createChapter(slug), ["chair"]);
  cycle = await openCycle(chair, slug);
  path = `/api/chapters/${slug}/cycles/${cycle.id}`;
  await env.DB.prepare("DELETE FROM send_count").run();
});
afterEach(() => vi.restoreAllMocks());

const people = async () => (await (await chair.get(`${path}/pnms`)).json()) as PnmRow[];
const start = (pnmIds: string[]) => chair.send("POST", `${path}/rooms`, { pnmIds });
const started = async (pnmIds: string[]) => {
  const response = await start(pnmIds);
  if (response.status !== 201) throw new Error(`start failed: ${response.status} ${await response.text()}`);
  return (await response.json()) as RoomStarted;
};
const erase = (id: string) => chair.send("DELETE", `${path}/pnms/${id}`);
const copyPhotos = (code: string, pnmIds: string[]) => chair.send("POST", `${path}/rooms/${code}/photos`, { pnmIds });
const roomPhotos = async (code: string) => (await env.PHOTOS.list({ prefix: `${code}/` })).objects.length;

// Two registered people, in the order the room shows them.
async function twoPeople() {
  await register(services, cycle.token, { email: "ana@school.test", name: "Ana Cruz" });
  await register(services, cycle.token, { email: "ben@school.test", name: "Ben Okoro" });
  return (await people()).map(({ id }) => id) as [string, string];
}

describe("starting a voting room", () => {
  it("copies names, and only the answers brothers may see", async () => {
    const ids = await twoPeople();
    await env.DB.prepare("UPDATE pnm SET preferred_name = 'Annie' WHERE id = ?").bind(ids[0]).run();
    const { code, hostKey, pnmIds } = await started(ids);
    expect(pnmIds).toEqual(ids);

    const { snapshot } = await joinHost(code, hostKey);
    expect(snapshot.pnms.map(({ name }) => name)).toEqual(["Ana Cruz (Annie)", "Ben Okoro"]);
    const shown = cycle.detail.form.questions.filter(({ audience }) => audience === "members");
    expect(snapshot.pnms[0]!.answers).toEqual(shown.map(({ id, label }) => ({ q: label, a: goodAnswers(shown)[id] })));
    const everything = JSON.stringify(snapshot);
    expect(everything).not.toContain("@school.test");
    expect(everything).not.toContain("answer to phone");

    const rooms = (await (await chair.get(`${path}/rooms`)).json()) as RoomCopy[];
    expect(rooms).toEqual([{ code, createdAt: expect.any(Number) as number }]);
  });

  it("holds back an answer whose question is chairs-only now, or was when they answered it", async () => {
    const save = async (baseVersion: number, majorAudience: string, phoneAudience: string) => {
      const questions = cycle.detail.form.questions.map((question) => ({
        ...question,
        audience: question.id === "major" ? majorAudience : question.id === "phone" ? phoneAudience : question.audience,
      }));
      const response = await chair.send("PUT", `${path}/form`, { baseVersion, questions });
      expect(((await response.json()) as CycleDetail).form.version).toBe(baseVersion + 1);
    };
    const ids = await twoPeople();
    await save(1, "chairs", "members");
    const { code, hostKey } = await started(ids);
    const { snapshot } = await joinHost(code, hostKey);
    expect(JSON.stringify(snapshot)).not.toContain("answer to major");
    expect(JSON.stringify(snapshot)).not.toContain("answer to phone");
    expect(JSON.stringify(snapshot)).toContain("answer to talk");
  });

  it("holds back an answer given in confidence to a question that was opened up, then removed", async () => {
    const [ana] = await twoPeople();
    const save = async (baseVersion: number, questions: unknown) =>
      expect((await chair.send("PUT", `${path}/form`, { baseVersion, questions })).status).toBe(200);
    const questions = cycle.detail.form.questions;
    await save(
      1,
      questions.map((question) => (question.id === "phone" ? { ...question, audience: "members" } : question)),
    );
    await save(
      2,
      questions.filter(({ id }) => id !== "phone" && id !== "talk"),
    );
    // Ana then edits their details, so they count as having filled in the newest form.
    await env.DB.prepare("UPDATE pnm SET form_version = 3 WHERE id = ?").bind(ana).run();

    const { code, hostKey } = await started([ana]);
    const shown = JSON.stringify((await joinHost(code, hostKey)).snapshot);
    expect(shown).not.toContain("answer to phone");
    expect(shown).toContain("answer to talk");
  });

  it("says how many people fit in a room", async () => {
    const response = await start(Array.from({ length: 501 }, () => crypto.randomUUID()));
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe("A room holds up to 500 people. Choose fewer.");
  });

  it("refuses people who withdrew, and ids from elsewhere", async () => {
    const [ana] = await twoPeople();
    expect((await start([crypto.randomUUID()])).status).toBe(400);
    expect((await start([])).status).toBe(400);
    await env.DB.prepare("UPDATE pnm SET status = 'withdrawn' WHERE id = ?").bind(ana).run();
    expect((await start([ana])).status).toBe(400);
  });

  it("gives the room its own copy of each photo", async () => {
    const ids = await twoPeople();
    const { code, hostKey } = await started(ids);
    const { client } = await joinHost(code, hostKey);
    expect(await (await copyPhotos(code, ids)).json()).toEqual({ failed: [] });
    const { photoUrl } = await client.next("pnmPhoto");
    expect(photoUrl).toMatch(new RegExp(`^/photos/${code}/`));
    expect(new Uint8Array(await (await chair.get(photoUrl)).arrayBuffer())).toEqual(JPEG);

    // Asking again makes no second copy.
    await copyPhotos(code, ids);
    expect(await roomPhotos(code)).toBe(2);
    expect((await copyPhotos("NOROOM", ids)).status).toBe(404);
  });
});

describe("erasing someone who was copied", () => {
  it("takes them off the list before voting starts", async () => {
    const [ana, ben] = await twoPeople();
    const { code, hostKey } = await started([ana, ben]);
    await copyPhotos(code, [ana, ben]);
    const { client } = await joinHost(code, hostKey);
    client.send({ type: "setBudget", yesBudget: 2 });
    await client.next("budget");

    expect((await erase(ana)).status).toBe(204);
    const { pnms, yesBudget } = await client.next("snapshot");
    expect(pnms).toMatchObject([{ name: "Ben Okoro", ordinal: 1 }]);
    expect(yesBudget).toBe(1);
    expect(await roomPhotos(code)).toBe(1);
  });

  it("keeps their place and votes once voting has started, without their details", async () => {
    const [ana, ben] = await twoPeople();
    const { code, hostKey } = await started([ana, ben]);
    await copyPhotos(code, [ana, ben]);
    const { client: host, snapshot } = await joinHost(code, hostKey);
    const roomId = snapshot.pnms[0]!.id;
    host.send({ type: "setFocus", pnmId: roomId });
    const { client: brother } = await joinBrother(code, "Alex");
    brother.send({ type: "vote", pnmId: roomId, value: "yes" });
    await host.next("tally");

    expect((await erase(ana)).status).toBe(204);
    const after = await host.next("snapshot");
    expect(after.pnms[0]).toMatchObject({ id: roomId, name: "Removed person", photoUrl: null, answers: [] });
    expect(after.pnms).toHaveLength(2);
    expect(after.hostOnly!.tallies[roomId]).toEqual({ yes: 1, no: 0 });
    expect(JSON.stringify(await brother.next("snapshot"))).not.toContain("Ana Cruz");
    expect(await roomPhotos(code)).toBe(1);

    // A photo still on its way doesn't come back to someone removed.
    expect(await env.ROOM.getByName(code).attachPhoto(roomId, `/photos/${code}/late`)).toBe(false);
  });

  it("works when the room has expired or its list was replaced", async () => {
    const [ana, ben] = await twoPeople();
    const expired = await started([ana]);
    await runDurableObjectAlarm(env.ROOM.getByName(expired.code));
    const replaced = await started([ana, ben]);
    const { client } = await joinHost(replaced.code, replaced.hostKey);
    client.send({ type: "importPnms", pnms: fakePnms(2) });
    await client.next("snapshot");
    expect((await erase(ana)).status).toBe(204);
    expect(await env.ROOM.getByName(expired.code).exists()).toBe(false);
  });

  it("erases nothing when a room can't be reached", async () => {
    const [ana] = await twoPeople();
    await started([ana]);
    vi.spyOn(VotingRoom.prototype, "removePnm").mockRejectedValue(new Error("down"));
    expect((await erase(ana)).status).toBe(503);
    expect((await people()).map(({ id }) => id)).toContain(ana);
    vi.mocked(VotingRoom.prototype.removePnm).mockRestore();
    expect((await erase(ana)).status).toBe(204);
  });

  it("erases nothing when a room was started after it looked", async () => {
    const [ana] = await twoPeople();
    await started([ana]);
    const remove = VotingRoom.prototype.removePnm;
    let late = "";
    vi.spyOn(VotingRoom.prototype, "removePnm").mockImplementationOnce(async function (this: VotingRoom, id) {
      late = (await started([ana])).code;
      return remove.call(this, id);
    });
    expect((await erase(ana)).status).toBe(503);
    expect((await people()).map(({ id }) => id)).toContain(ana);
    expect((await erase(ana)).status).toBe(204);
    expect(await count(`room_copy_pnm WHERE room_code = '${late}'`)).toBe(0);
  });

  it("leaves no photo behind when the room didn't answer", async () => {
    const [ana] = await twoPeople();
    const { code } = await started([ana]);
    vi.spyOn(VotingRoom.prototype, "attachPhoto").mockRejectedValueOnce(new Error("down"));
    expect(await (await copyPhotos(code, [ana])).json()).toEqual({ failed: [ana] });
    expect((await erase(ana)).status).toBe(204);
    expect(await roomPhotos(code)).toBe(0);
  });

  it("can't miss a room that is still being filled", async () => {
    const [ana, ben] = await twoPeople();
    const load = VotingRoom.prototype.loadCopies;
    const statuses: number[] = [];
    vi.spyOn(VotingRoom.prototype, "loadCopies").mockImplementation(async function (this: VotingRoom, copies) {
      statuses.push((await erase(ana)).status);
      // Stands in for an erase that had already passed its check.
      await env.DB.prepare("DELETE FROM room_copy_pnm WHERE pnm_id = ?").bind(ben).run();
      return load.call(this, copies);
    });
    const { code, hostKey } = await started([ana, ben]);
    expect(statuses).toEqual([503]);
    const { snapshot } = await joinHost(code, hostKey);
    expect(snapshot.pnms.map(({ name }) => name)).toEqual(["Ana Cruz"]);
    expect((await erase(ana)).status).toBe(204);
  });
});

describe("the daily job", () => {
  const age = () => env.DB.prepare("UPDATE cycle SET opens_at = 1, deadline_at = 2 WHERE id = ?").bind(cycle.id).run();
  const left = () => count(`pnm WHERE cycle_id = '${cycle.id}'`);

  it("removes old PNMs from their rooms before erasing them", async () => {
    const ids = await twoPeople();
    const { code, hostKey } = await started(ids);
    await age();
    await cleanUp(env, Date.now() + 361 * DAY_MS);
    expect(await left()).toBe(0);
    expect((await joinHost(code, hostKey)).snapshot.pnms).toEqual([]);
  });

  it("keeps someone for the next run when their room fails, and still erases the others", async () => {
    const [ana] = await twoPeople();
    await started([ana]);
    await age();
    vi.spyOn(VotingRoom.prototype, "removePnm").mockRejectedValue(new Error("down"));
    await cleanUp(env, Date.now() + 361 * DAY_MS);
    expect(await left()).toBe(1);
    vi.mocked(VotingRoom.prototype.removePnm).mockRestore();
    await cleanUp(env, Date.now() + 361 * DAY_MS);
    expect(await left()).toBe(0);
  });

  it("erases everything else when a room can't be reached", async () => {
    const [ana, ben] = await twoPeople();
    await started([ana]);
    await age();
    vi.spyOn(VotingRoom.prototype, "exists").mockRejectedValue(new Error("down"));
    await cleanUp(env, Date.now() + 361 * DAY_MS);
    expect(await count(`pnm WHERE id = '${ben}'`)).toBe(0);
  });

  it("deletes photos an expired room never learned about", async () => {
    const [ana] = await twoPeople();
    const { code } = await started([ana]);
    vi.spyOn(VotingRoom.prototype, "attachPhoto").mockRejectedValueOnce(new Error("down"));
    await copyPhotos(code, [ana]);
    await runDurableObjectAlarm(env.ROOM.getByName(code));
    expect(await roomPhotos(code)).toBe(1);
    await cleanUp(env);
    expect(await roomPhotos(code)).toBe(0);
  });

  it("stays under the 50 database queries a free plan allows, however much there is to erase", async () => {
    const ids = await twoPeople();
    for (let room = 0; room < 4; room++) {
      const { code } = await started(ids);
      if (room < 2) await runDurableObjectAlarm(env.ROOM.getByName(code));
    }
    await env.DB.prepare(
      `INSERT INTO photo (id, chapter_id, r2_key, content_type, created_at)
       SELECT ?1 || value, chapter_id, ?1 || value, 'image/jpeg', 1
       FROM cycle, json_each(?2) WHERE cycle.id = ?1`,
    )
      .bind(cycle.id, JSON.stringify(Array.from({ length: 120 }, (_, index) => index)))
      .run();
    await age();

    const queries = vi.spyOn(env.DB, "prepare");
    await cleanUp(env, Date.now() + 361 * DAY_MS);
    const used = queries.mock.calls.length;
    queries.mockRestore();
    expect(await left()).toBe(0);
    expect(await count(`photo WHERE id LIKE '${cycle.id}%'`)).toBe(0);
    expect(used).toBeGreaterThan(9);
    expect(used).toBeLessThan(25);
  });

  it("forgets rooms that have expired", async () => {
    const [ana, ben] = await twoPeople();
    const gone = await started([ana]);
    const kept = await started([ben]);
    await runDurableObjectAlarm(env.ROOM.getByName(gone.code));
    await cleanUp(env);
    const rooms = (await (await chair.get(`${path}/rooms`)).json()) as RoomCopy[];
    expect(rooms.map(({ code }) => code)).toEqual([kept.code]);
  });
});
