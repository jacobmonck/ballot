import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { z } from "zod";
import type { ChairEvent, EventInfo } from "../../shared/api";
import { auditEntry } from "../audit";
import type { Member, MemberEnv } from "../auth/guards";
import { generateRoomCode } from "../code";
import { notFound, readJson } from "../http";
import { siteOrigins } from "../origins";
import { findCycle } from "./cycles";

export interface EventRow {
  id: string;
  chapter_id: string;
  cycle_id: string;
  token: string;
  title: string;
  description: string;
  place: string;
  starts_at: number;
  ends_at: number;
}

export type CountedEvent = EventRow & { here: number };

export const EVENT_WITH_COUNT = `SELECT event.*,
  (SELECT COUNT(*) FROM attendance WHERE attendance.event_id = event.id) AS here FROM event`;

const eventBody = z
  .object({
    title: z.string().trim().min(1, "Give the event a name.").max(80),
    place: z.string().trim().min(1, "Say where it is.").max(120),
    description: z.string().trim().max(1_000),
    startsAt: z.number().int().positive(),
    endsAt: z.number().int().positive(),
  })
  .refine(({ startsAt, endsAt }) => endsAt > startsAt, "The event must end after it starts.");

export function eventInfo(row: CountedEvent): EventInfo {
  return {
    id: row.id,
    cycleId: row.cycle_id,
    title: row.title,
    description: row.description,
    place: row.place,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    here: row.here,
  };
}

const chairEvent = (row: CountedEvent): ChairEvent => ({
  ...eventInfo(row),
  checkInUrl: `${siteOrigins()[0]}/e/${row.token}`,
});

// The event behind a printed code. Anyone holding the code may look it up.
export async function eventByToken(token: string): Promise<EventRow> {
  const row = await env.DB.prepare("SELECT * FROM event WHERE token = ?").bind(token.toUpperCase()).first<EventRow>();
  if (!row) throw notFound();
  return row;
}

// The chapter comes from the caller's membership, so an id from another chapter finds nothing.
export async function findEvent({ chapter }: Member, id: string): Promise<EventRow> {
  const row = await env.DB.prepare("SELECT * FROM event WHERE chapter_id = ? AND id = ?")
    .bind(chapter.id, id)
    .first<EventRow>();
  if (!row) throw notFound();
  return row;
}

export async function findCountedEvent({ chapter }: Member, id: string): Promise<CountedEvent> {
  const row = await env.DB.prepare(`${EVENT_WITH_COUNT} WHERE chapter_id = ? AND id = ?`)
    .bind(chapter.id, id)
    .first<CountedEvent>();
  if (!row) throw notFound();
  return row;
}

// Mounted at /chapters/:chapter/cycles/:cycle/events, for chairs.
export const cycleEvents = new Hono<MemberEnv>();

async function inCycle(member: Member, cycleId: string, eventId: string): Promise<CountedEvent> {
  const row = await findCountedEvent(member, eventId);
  if (row.cycle_id !== cycleId) throw notFound();
  return row;
}

cycleEvents.get("/", async (c) => {
  const member = c.get("member");
  const cycle = await findCycle(member, c.req.param("cycle")!);
  const { results } = await env.DB.prepare(
    `${EVENT_WITH_COUNT} WHERE chapter_id = ? AND cycle_id = ? ORDER BY starts_at, created_at`,
  )
    .bind(member.chapter.id, cycle.id)
    .all<CountedEvent>();
  return c.json<ChairEvent[]>(results.map(chairEvent));
});

cycleEvents.post("/", async (c) => {
  const member = c.get("member");
  const cycle = await findCycle(member, c.req.param("cycle")!);
  const { title, place, description, startsAt, endsAt } = await readJson(c, eventBody);
  const id = crypto.randomUUID();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO event (id, chapter_id, cycle_id, token, title, description, place, starts_at, ends_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      // As short and as hard to guess as a registration link.
    ).bind(
      id,
      member.chapter.id,
      cycle.id,
      generateRoomCode() + generateRoomCode(),
      title,
      description,
      place,
      startsAt,
      endsAt,
      Date.now(),
    ),
    auditEntry(member, "event.create", id),
  ]);
  return c.json(chairEvent(await findCountedEvent(member, id)), 201);
});

// The token never changes, so codes already printed keep working.
cycleEvents.put("/:event", async (c) => {
  const member = c.get("member");
  const { id } = await inCycle(member, c.req.param("cycle")!, c.req.param("event"));
  const { title, place, description, startsAt, endsAt } = await readJson(c, eventBody);

  await env.DB.batch([
    env.DB.prepare(
      "UPDATE event SET title = ?, place = ?, description = ?, starts_at = ?, ends_at = ? WHERE id = ?",
    ).bind(title, place, description, startsAt, endsAt, id),
    auditEntry(member, "event.update", id),
  ]);
  return c.json(chairEvent(await findCountedEvent(member, id)));
});

cycleEvents.delete("/:event", async (c) => {
  const member = c.get("member");
  const { id } = await inCycle(member, c.req.param("cycle")!, c.req.param("event"));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM event WHERE id = ?").bind(id),
    auditEntry(member, "event.delete", id),
  ]);
  return c.body(null, 204);
});
