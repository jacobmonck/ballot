import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { z } from "zod";
import type { RoomCopy, RoomStarted } from "../../shared/api";
import type { QA } from "../../shared/protocol";
import { type Answers, MAX_PERSON_NAME, type Question } from "../../shared/registration";
import { auditEntry } from "../audit";
import type { MemberEnv } from "../auth/guards";
import { HttpError, notFound, readJson } from "../http";
import { PHOTO_PATH_PREFIX } from "../photos";
import { claimRoom } from "../rooms";
import { findCycle } from "./cycles";

const MAX_ROOM_PNMS = 500;
const PHOTOS_PER_REQUEST = 10;
// Filling a room takes seconds. After this long, the request that was doing it has died.
const FILLING_MS = 60_000;

interface Copied {
  id: string;
  name: string;
  preferred_name: string | null;
  photo_id: string | null;
  form_version: number;
  answers: string;
}

// The preferred name in brackets, unless that makes it longer than a room shows.
function roomName({ name, preferred_name }: Copied): string {
  const both = preferred_name ? `${name} (${preferred_name})` : name;
  return both.length <= MAX_PERSON_NAME ? both : name;
}

// Picks the answers brothers may see. A question has to be open to them both now and on the form this person
// filled in, so neither an answer given in confidence nor one made private since ever reaches a room.
function openAnswers(forms: Map<number, Question[]>, pnm: Copied): QA[] {
  const newest = new Map<string, Question>();
  const everPrivate = new Set<string>();
  for (const questions of forms.values()) {
    for (const question of questions) {
      newest.set(question.id, question);
      if (question.audience !== "members") everPrivate.add(question.id);
    }
  }

  const answers = JSON.parse(pnm.answers) as Answers;
  const own = forms.get(pnm.form_version) ?? [];
  // Answers to questions that have since been removed. Nothing says which version they were given to, so the
  // question must have been open in all of them.
  const older = [...newest.values()].filter(
    ({ id }) => !everPrivate.has(id) && !own.some((question) => question.id === id),
  );
  return [...own, ...older]
    .filter(({ id, audience }) => audience === "members" && newest.get(id)!.audience === "members")
    .flatMap(({ id, label }) => (answers[id] ? [{ q: label, a: answers[id] }] : []));
}

// A copied photo's file. Named after the person's id in the room, so it can be deleted even if the room never
// learned about it.
const roomPhotoKey = (code: string, roomPnmId: string) => `${code}/${roomPnmId}`;

// Mounted at /chapters/:chapter/cycles/:cycle/rooms, for chairs. The rooms themselves are ordinary ones.
export const rooms = new Hono<MemberEnv>();

rooms.get("/", async (c) => {
  const cycle = await findCycle(c.get("member"), c.req.param("cycle")!);
  const { results } = await env.DB.prepare(
    "SELECT room_code AS code, created_at AS createdAt FROM room_copy WHERE cycle_id = ? ORDER BY created_at DESC",
  )
    .bind(cycle.id)
    .all<RoomCopy>();
  return c.json(results);
});

rooms.post("/", async (c) => {
  const member = c.get("member");
  const cycle = await findCycle(member, c.req.param("cycle")!);
  const body = await readJson(
    c,
    z.object({
      pnmIds: z
        .array(z.string().max(64))
        .min(1)
        .max(MAX_ROOM_PNMS, `A room holds up to ${MAX_ROOM_PNMS} people. Choose fewer.`),
    }),
  );
  const ids = [...new Set(body.pnmIds)];

  const { results: people } = await env.DB.prepare(
    `SELECT id, name, preferred_name, photo_id, form_version, answers FROM pnm
     WHERE cycle_id = ? AND status = 'registered' AND id IN (SELECT value FROM json_each(?))
     ORDER BY name COLLATE NOCASE, id`,
  )
    .bind(cycle.id, JSON.stringify(ids))
    .all<Copied>();
  if (people.length !== ids.length) {
    throw new HttpError(400, "bad_request", "Someone you chose has withdrawn or been erased. Check the list again.");
  }
  const { results: versions } = await env.DB.prepare(
    "SELECT version, questions FROM registration_form WHERE cycle_id = ? ORDER BY version",
  )
    .bind(cycle.id)
    .all<{ version: number; questions: string }>();
  const forms = new Map(versions.map(({ version, questions }) => [version, JSON.parse(questions) as Question[]]));

  const room = await claimRoom(env);
  if (!room) throw new HttpError(503, "busy", "Couldn't start a room. Try again.");
  const copies = people.map((pnm) => ({ id: crypto.randomUUID(), pnm }));

  // Written before the room is filled, so there's never a copy that erasing someone can't find.
  await env.DB.batch([
    // Left by an expired room that had the same code.
    env.DB.prepare("DELETE FROM room_copy WHERE room_code = ?").bind(room.code),
    env.DB.prepare(
      "INSERT INTO room_copy (room_code, chapter_id, cycle_id, created_by, created_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(room.code, member.chapter.id, cycle.id, member.membershipId, Date.now()),
    env.DB.prepare(
      `INSERT INTO room_copy_pnm (room_code, pnm_id, room_pnm_id)
       SELECT ?1, value ->> 'pnm', value ->> 'id' FROM json_each(?2)`,
    ).bind(room.code, JSON.stringify(copies.map(({ id, pnm }) => ({ id, pnm: pnm.id })))),
    auditEntry(member, "room.create", `${cycle.id}:${room.code}`),
  ]);

  const stub = env.ROOM.getByName(room.code);
  await stub.loadCopies(copies.map(({ id, pnm }) => ({ id, name: roomName(pnm), answers: openAnswers(forms, pnm) })));

  // Anyone erased in the meantime comes back out.
  const { results: linked } = await env.DB.prepare("SELECT pnm_id FROM room_copy_pnm WHERE room_code = ?")
    .bind(room.code)
    .all<{ pnm_id: string }>();
  const still = new Set(linked.map(({ pnm_id }) => pnm_id));
  for (const { id, pnm } of copies) if (!still.has(pnm.id)) await stub.removePnm(id);
  await env.DB.prepare("UPDATE room_copy SET loaded_at = ? WHERE room_code = ?").bind(Date.now(), room.code).run();

  const pnmIds = people.filter(({ id, photo_id }) => photo_id && still.has(id)).map(({ id }) => id);
  return c.json<RoomStarted>({ ...room, pnmIds }, 201);
});

// Copies a few photos into the room's own storage, which the room empties when it expires.
rooms.post("/:code/photos", async (c) => {
  const cycle = await findCycle(c.get("member"), c.req.param("cycle")!);
  const code = c.req.param("code");
  const { pnmIds } = await readJson(
    c,
    z.object({ pnmIds: z.array(z.string().max(64)).min(1).max(PHOTOS_PER_REQUEST) }),
  );
  const copy = await env.DB.prepare("SELECT 1 FROM room_copy WHERE room_code = ? AND cycle_id = ?")
    .bind(code, cycle.id)
    .first();
  if (!copy) throw notFound();

  const { results: photos } = await env.DB.prepare(
    `SELECT pnm.id, room_pnm_id, r2_key, content_type FROM room_copy_pnm
     JOIN pnm ON pnm.id = room_copy_pnm.pnm_id JOIN photo ON photo.id = pnm.photo_id
     WHERE room_code = ? AND pnm.id IN (SELECT value FROM json_each(?))`,
  )
    .bind(code, JSON.stringify(pnmIds))
    .all<{ id: string; room_pnm_id: string; r2_key: string; content_type: string }>();

  const stub = env.ROOM.getByName(code);
  const failed: string[] = [];
  for (const { id, room_pnm_id: roomPnmId, r2_key: source, content_type: contentType } of photos) {
    try {
      const photo = await env.PHOTOS.get(source);
      if (!photo) throw new Error("missing file");
      const key = roomPhotoKey(code, roomPnmId);
      await env.PHOTOS.put(key, await photo.arrayBuffer(), { httpMetadata: { contentType } });
      await stub.attachPhoto(roomPnmId, `${PHOTO_PATH_PREFIX}${key}`);
      // Erasing deletes this row and then the file, so a file saved too late for that is deleted here.
      const linked = await env.DB.prepare("SELECT 1 FROM room_copy_pnm WHERE room_code = ? AND pnm_id = ?")
        .bind(code, id)
        .first();
      if (!linked) await env.PHOTOS.delete(key);
    } catch (error) {
      console.error("Photo not copied", error instanceof Error ? error.message : "unknown");
      failed.push(id);
    }
  }
  return c.json({ failed });
});

// One person in one room.
interface Copy {
  room_code: string;
  pnm_id: string;
  room_pnm_id: string;
  created_at: number;
  loaded_at: number | null;
}

const COPY_SQL = `SELECT room_copy.room_code, pnm_id, room_pnm_id, room_copy.created_at, loaded_at
  FROM room_copy_pnm JOIN room_copy ON room_copy.room_code = room_copy_pnm.room_code`;

// Takes people out of rooms, and returns how many couldn't be. However many there are, this takes one database
// query, because a free plan allows 50 in a run.
async function removeCopies(copies: Copy[]): Promise<number> {
  const removed: Copy[] = [];
  for (const copy of copies) {
    try {
      if (copy.loaded_at === null && copy.created_at > Date.now() - FILLING_MS) throw new Error("still being filled");
      await env.ROOM.getByName(copy.room_code).removePnm(copy.room_pnm_id);
      removed.push(copy);
    } catch (error) {
      console.error(`Not erased from room ${copy.room_code}`, error instanceof Error ? error.message : "unknown");
    }
  }
  if (removed.length > 0) {
    await env.DB.prepare(
      `DELETE FROM room_copy_pnm WHERE (room_code, pnm_id) IN
         (SELECT value ->> 'room_code', value ->> 'pnm_id' FROM json_each(?))`,
    )
      .bind(JSON.stringify(removed))
      .run();
    await env.PHOTOS.delete(removed.map((copy) => roomPhotoKey(copy.room_code, copy.room_pnm_id)));
  }
  return copies.length - removed.length;
}

// Removes someone from every room they were copied to. Throws if any room couldn't do it, so the caller must not
// erase them yet. Running it again is safe.
export async function eraseFromRooms(pnmId: string): Promise<void> {
  const { results } = await env.DB.prepare(`${COPY_SQL} WHERE pnm_id = ?`).bind(pnmId).all<Copy>();
  if ((await removeCopies(results)) > 0) throw new Error("a room still has them");
}

// Removes PNMs who registered before a time, in cycles that ended before it, from their rooms. Any that a room
// couldn't remove stay for the next run.
export async function eraseOldFromRooms(before: number, limit: number): Promise<void> {
  const { results } = await env.DB.prepare(
    `${COPY_SQL} JOIN pnm ON pnm.id = pnm_id JOIN cycle ON cycle.id = pnm.cycle_id
     WHERE pnm.created_at < ?1 AND cycle.deadline_at < ?1 LIMIT ?2`,
  )
    .bind(before, limit)
    .all<Copy>();
  await removeCopies(results);
}

// Forgets rooms that have expired, with any photos they never learned about.
export async function forgetExpiredRooms(limit: number): Promise<void> {
  const { results } = await env.DB.prepare("SELECT room_code FROM room_copy ORDER BY created_at LIMIT ?")
    .bind(limit)
    .all<{ room_code: string }>();
  const expired: string[] = [];
  for (const { room_code: code } of results) {
    try {
      if (await env.ROOM.getByName(code).exists()) continue;
      // A room holds fewer people than one listing returns.
      const { objects } = await env.PHOTOS.list({ prefix: `${code}/` });
      if (objects.length > 0) await env.PHOTOS.delete(objects.map(({ key }) => key));
      expired.push(code);
    } catch (error) {
      console.error(`Room ${code} not checked`, error instanceof Error ? error.message : "unknown");
    }
  }
  if (expired.length === 0) return;
  await env.DB.prepare("DELETE FROM room_copy WHERE room_code IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(expired))
    .run();
}
