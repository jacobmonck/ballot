import { env } from "cloudflare:workers";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { Attendance, EventInfo, PnmStatus, Roster } from "../../shared/api";
import { checkInState, helperMayCorrect } from "../../shared/events";
import { auditEntry } from "../audit";
import type { Member, MemberEnv } from "../auth/guards";
import { HttpError, notFound, readJson } from "../http";
import { type CountedEvent, EVENT_WITH_COUNT, eventInfo, type EventRow, findCountedEvent, findEvent } from "./events";

type CheckedInBy = { method: "code" } | { method: "helper"; membershipId: string };

export const eventTimes = ({ starts_at: startsAt, ends_at: endsAt }: EventRow) => ({ startsAt, endsAt });

const closed = (message: string) => new HttpError(403, "check_in_closed", message);

export function requireCheckInOpen(event: EventRow) {
  const state = checkInState(eventTimes(event), Date.now());
  if (state === "early") throw closed("Check-in hasn't opened yet.");
  if (state === "over") throw closed("This event is over.");
}

// Picks a PNM by email, for someone a batch has only just added.
export const PNM_BY_EMAIL =
  "pnm.person_id = (SELECT id FROM person WHERE person.chapter_id = pnm.chapter_id AND person.email = ?1)";

// What every way of checking in does. Repeating it changes nothing, and someone who withdrew counts as back.
// `who` is SQL that picks the PNM by the parameter ?1.
export function checkInStatements(
  event: EventRow,
  pnm: string,
  by: CheckedInBy,
  who = "pnm.id = ?1",
): D1PreparedStatement[] {
  const now = Date.now();
  return [
    env.DB.prepare(
      `INSERT INTO attendance (chapter_id, cycle_id, event_id, pnm_id, method, recorded_by, at)
       SELECT pnm.chapter_id, pnm.cycle_id, ?2, pnm.id, ?3, ?4, ?5 FROM pnm
       WHERE ${who} AND pnm.cycle_id = ?6
       ON CONFLICT DO NOTHING`,
    ).bind(pnm, event.id, by.method, by.method === "helper" ? by.membershipId : null, now, event.cycle_id),
    env.DB.prepare(
      `UPDATE pnm SET status = 'registered', updated_at = ?2 WHERE ${who} AND cycle_id = ?3 AND status = 'withdrawn'`,
    ).bind(pnm, now, event.cycle_id),
  ];
}

// Withdrawing is the PNM's decision, so nobody undoes it without being asked.
function requireBack(pnm: { status: PnmStatus } | null, rejoin: boolean) {
  if (pnm?.status === "withdrawn" && !rejoin) {
    throw new HttpError(409, "withdrawn", "They withdrew. Checking in registers them again.");
  }
}

// Checks one person in and says when they were first checked in.
export async function checkIn(
  event: EventRow,
  pnmId: string,
  by: CheckedInBy,
  rejoin: boolean,
): Promise<{ at: number }> {
  const pnm = await env.DB.prepare("SELECT status FROM pnm WHERE id = ? AND cycle_id = ?")
    .bind(pnmId, event.cycle_id)
    .first<{ status: PnmStatus }>();
  requireBack(pnm, rejoin);

  if (pnm) await env.DB.batch(checkInStatements(event, pnmId, by));
  const row = await env.DB.prepare("SELECT at FROM attendance WHERE event_id = ? AND pnm_id = ?")
    .bind(event.id, pnmId)
    .first<{ at: number }>();
  if (!row) throw new HttpError(404, "not_found", "They're no longer registered.");
  return row;
}

// Mounted at /chapters/:chapter/events, for helpers and chairs. Nothing here may return an email or an answer.
export const chapterEvents = new Hono<MemberEnv>();

function requireCorrectable({ roles }: Member, event: EventRow) {
  if (roles.includes("chair") || helperMayCorrect(eventTimes(event), Date.now())) return;
  throw closed("Only chairs can change this list now.");
}

// The event in the route, if this person may change its list at the moment.
async function correctable(c: Context<MemberEnv>): Promise<{ member: Member; event: EventRow }> {
  const member = c.get("member");
  const event = await findEvent(member, c.req.param("event")!);
  requireCorrectable(member, event);
  return { member, event };
}

chapterEvents.get("/", async (c) => {
  const { results } = await env.DB.prepare(
    `${EVENT_WITH_COUNT} JOIN cycle ON cycle.id = event.cycle_id
     WHERE event.chapter_id = ? AND cycle.closed_at IS NULL ORDER BY ABS(starts_at - ?)`,
  )
    .bind(c.get("member").chapter.id, Date.now())
    .all<CountedEvent>();
  return c.json<EventInfo[]>(results.map(eventInfo));
});

chapterEvents.get("/:event", async (c) => {
  const member = c.get("member");
  const event = await findCountedEvent(member, c.req.param("event"));
  const { results } = await env.DB.prepare(
    `SELECT id, name, preferred_name, photo_id, status FROM pnm
     WHERE chapter_id = ? AND cycle_id = ? ORDER BY name COLLATE NOCASE`,
  )
    .bind(member.chapter.id, event.cycle_id)
    .all<{ id: string; name: string; preferred_name: string | null; photo_id: string | null; status: PnmStatus }>();

  return c.json<Roster>({
    event: eventInfo(event),
    people: results.map((row) => ({
      id: row.id,
      name: row.name,
      preferredName: row.preferred_name,
      photoUrl: row.photo_id && `/api/chapters/${member.chapter.slug}/photos/${row.photo_id}`,
      status: row.status,
    })),
  });
});

// Asked for every few seconds during an event, so it holds only what changes.
chapterEvents.get("/:event/attendance", async (c) => {
  const event = await findEvent(c.get("member"), c.req.param("event"));
  const { results: here } = await hereStatement(event).all<Attendance["here"][number]>();
  if (checkInState(eventTimes(event), Date.now()) !== "open") return c.json<Attendance>({ here, waiting: [] });
  const { results: waiting } = await waitingStatement(event).all<Attendance["waiting"][number]>();
  return c.json<Attendance>({ here, waiting });
});

chapterEvents.put("/:event/attendance/:pnm", async (c) => {
  const { member, event } = await correctable(c);
  const { rejoin } = await readJson(c, z.object({ rejoin: z.boolean().optional() }));
  const by = { method: "helper", membershipId: member.membershipId } as const;
  return c.json(await checkIn(event, c.req.param("pnm"), by, rejoin ?? false));
});

chapterEvents.delete("/:event/attendance/:pnm", async (c) => {
  const { member, event } = await correctable(c);
  const pnmId = c.req.param("pnm");
  const listed = await env.DB.prepare("SELECT 1 FROM attendance WHERE event_id = ? AND pnm_id = ?")
    .bind(event.id, pnmId)
    .first();
  // Two helpers undoing the same person both get the result they wanted, and it's logged once.
  if (listed) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM attendance WHERE event_id = ? AND pnm_id = ?").bind(event.id, pnmId),
      auditEntry(member, "attendance.undo", `${event.id}:${pnmId}`),
    ]);
  } else if (!(await inCycle(event, pnmId))) throw notFound();
  return c.body(null, 204);
});

async function inCycle(event: EventRow, pnmId: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT 1 FROM pnm WHERE id = ? AND cycle_id = ?")
    .bind(pnmId, event.cycle_id)
    .first();
  return row !== null;
}

// These two run every few seconds on every helper's phone, and D1 charges for each row they read.
export const hereStatement = (event: EventRow) =>
  env.DB.prepare("SELECT pnm_id AS pnmId, at FROM attendance WHERE event_id = ? ORDER BY at DESC, pnm_id").bind(
    event.id,
  );

// People who signed up at this event and haven't entered their code. Someone who tried twice is listed once.
export const waitingStatement = (event: EventRow) =>
  env.DB.prepare(
    `SELECT p.id, p.name FROM pending_registration p
     WHERE p.event_id = ?1
       AND NOT EXISTS (SELECT 1 FROM pending_registration newer WHERE newer.event_id = ?1 AND newer.email = p.email
                         AND (newer.created_at, newer.id) > (p.created_at, p.id))
       -- Each step finds one row by its key. CROSS JOIN keeps this order, or it would walk the whole list instead.
       AND NOT EXISTS (SELECT 1 FROM person
                         CROSS JOIN pnm ON pnm.cycle_id = p.cycle_id AND pnm.person_id = person.id
                         CROSS JOIN attendance ON attendance.event_id = ?1 AND attendance.pnm_id = pnm.id
                         WHERE person.chapter_id = p.chapter_id AND person.email = p.email)
     ORDER BY p.created_at`,
  ).bind(event.id);

// Registers and checks in someone a helper can see, without their code. Their email stays unconfirmed. The
// submission stays too, so the code on their own phone still works.
chapterEvents.post("/:event/waiting/:pending", async (c) => {
  const member = c.get("member");
  const event = await findEvent(member, c.req.param("event"));
  requireCheckInOpen(event);
  const pending = await env.DB.prepare("SELECT id, email FROM pending_registration WHERE id = ? AND event_id = ?")
    .bind(c.req.param("pending"), event.id)
    .first<{ id: string; email: string }>();
  if (!pending) throw new HttpError(404, "not_found", "They've already been let in, or their sign-up is gone.");

  const { rejoin } = await readJson(c, z.object({ rejoin: z.boolean().optional() }));
  const existing = await env.DB.prepare(`SELECT status FROM pnm WHERE ${PNM_BY_EMAIL} AND cycle_id = ?2`)
    .bind(pending.email, event.cycle_id)
    .first<{ status: PnmStatus }>();
  requireBack(existing, rejoin ?? false);

  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO person (id, chapter_id, email, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING",
    ).bind(crypto.randomUUID(), member.chapter.id, pending.email, now),
    env.DB.prepare(
      `INSERT INTO pnm (id, chapter_id, cycle_id, person_id, name, preferred_name, photo_id, form_version, answers,
                        unconfirmed, created_at, updated_at)
       SELECT ?1, p.chapter_id, p.cycle_id, person.id, p.name, p.preferred_name, p.photo_id, p.form_version, p.answers,
              1, ?2, ?2
       FROM pending_registration p JOIN person ON person.chapter_id = p.chapter_id AND person.email = p.email
       WHERE p.id = ?3
       ON CONFLICT (cycle_id, person_id) DO NOTHING`,
    ).bind(crypto.randomUUID(), now, pending.id),
    ...checkInStatements(event, pending.email, { method: "helper", membershipId: member.membershipId }, PNM_BY_EMAIL),
    auditEntry(member, "attendance.let_in", `${event.id}:${pending.id}`),
  ]);
  return c.json({ ok: true });
});
