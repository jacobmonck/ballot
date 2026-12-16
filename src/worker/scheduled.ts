import { eraseFromRooms, forgetRoom } from "./recruitment/roomCopies";

const DAY_MS = 24 * 60 * 60 * 1000;
const PENDING_LIFE_MS = 7 * DAY_MS;
// Long enough that a photo still being uploaded is never taken for an abandoned one.
const LOOSE_PHOTO_MS = DAY_MS;
// Registrations go within a year of the deadline, as the form promises.
const PNM_LIFE_MS = 360 * DAY_MS;
const PHOTO_BATCH = 50;
const MAX_BATCHES = 40;
// Each takes a request to a room, and one run may only make so many.
const MAX_LEAVING = 300;
const MAX_ROOMS = 200;

// Both dates must be old, so a deadline typed with the wrong year can't erase new registrations.
const EXPIRED_PNM = `pnm.created_at < ?1
  AND EXISTS (SELECT 1 FROM cycle WHERE cycle.id = pnm.cycle_id AND cycle.deadline_at < ?1)`;

// Takes people about to be erased out of the voting rooms they were copied to.
async function leaveRooms(env: Env, erasedBefore: number) {
  const { results: leaving } = await env.DB.prepare(
    `SELECT id FROM pnm WHERE ${EXPIRED_PNM}
       AND EXISTS (SELECT 1 FROM room_copy_pnm WHERE room_copy_pnm.pnm_id = pnm.id) LIMIT ?2`,
  )
    .bind(erasedBefore, MAX_LEAVING)
    .all<{ id: string }>();
  for (const { id } of leaving) {
    try {
      await eraseFromRooms(id);
    } catch (error) {
      console.error("Not erased from a room yet", error instanceof Error ? error.message : "unknown");
    }
  }
}

async function forgetRooms(env: Env) {
  const { results: rooms } = await env.DB.prepare("SELECT room_code FROM room_copy ORDER BY created_at LIMIT ?")
    .bind(MAX_ROOMS)
    .all<{ room_code: string }>();
  for (const { room_code: code } of rooms) {
    try {
      await forgetRoom(code);
    } catch (error) {
      console.error("Room not checked", error instanceof Error ? error.message : "unknown");
    }
  }
}

// The daily job: erases old registrations, submissions nobody confirmed, photos nothing points to, and expired codes and sign-ins.
// Every step can be repeated safely, so a run that fails is finished by the next one.
export async function cleanUp(env: Env, now = Date.now()): Promise<void> {
  const before = (age: number) => now - age;
  await leaveRooms(env, before(PNM_LIFE_MS));

  await env.DB.batch([
    env.DB.prepare("DELETE FROM pnm_code WHERE expires_at < ?").bind(before(DAY_MS)),
    env.DB.prepare("DELETE FROM pending_registration WHERE created_at < ?").bind(before(PENDING_LIFE_MS)),
    // Anyone still in a voting room waits for the next run.
    env.DB.prepare(
      `DELETE FROM pnm WHERE ${EXPIRED_PNM}
         AND NOT EXISTS (SELECT 1 FROM room_copy_pnm WHERE room_copy_pnm.pnm_id = pnm.id)`,
    ).bind(before(PNM_LIFE_MS)),
    env.DB.prepare(
      `DELETE FROM person WHERE user_id IS NULL AND created_at < ?
         AND NOT EXISTS (SELECT 1 FROM pnm WHERE pnm.person_id = person.id)`,
    ).bind(before(PNM_LIFE_MS)),
    env.DB.prepare("DELETE FROM pnm_session WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM send_count WHERE last_sent_at < ?").bind(before(2 * DAY_MS)),
    // Better Auth stores dates as ISO text. Its rate limit keys hold IP addresses.
    env.DB.prepare('DELETE FROM "verification" WHERE "expiresAt" < ?').bind(new Date(now).toISOString()),
    env.DB.prepare('DELETE FROM "session" WHERE "expiresAt" < ?').bind(new Date(now).toISOString()),
    env.DB.prepare('DELETE FROM "rateLimit" WHERE "lastRequest" < ?').bind(before(DAY_MS)),
  ]);

  await forgetRooms(env);

  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const { results } = await env.DB.prepare(
      `SELECT id, r2_key FROM photo WHERE created_at < ?
         AND NOT EXISTS (SELECT 1 FROM pnm WHERE pnm.photo_id = photo.id)
         AND NOT EXISTS (SELECT 1 FROM pending_registration p WHERE p.photo_id = photo.id)
       LIMIT ?`,
    )
      .bind(before(LOOSE_PHOTO_MS), PHOTO_BATCH)
      .all<{ id: string; r2_key: string }>();
    if (results.length === 0) return;

    await env.PHOTOS.delete(results.map(({ r2_key }) => r2_key));
    await env.DB.batch(results.map(({ id }) => env.DB.prepare("DELETE FROM photo WHERE id = ?").bind(id)));
  }
}
