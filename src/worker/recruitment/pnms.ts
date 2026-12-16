import { env } from "cloudflare:workers";
import { Hono } from "hono";
import type { PnmDetail, PnmRow, PnmStatus } from "../../shared/api";
import { toCsv } from "../../shared/csv";
import type { Answers, Question } from "../../shared/registration";
import { formatZoned } from "../../shared/time";
import { auditEntry } from "../audit";
import { type Member, type MemberEnv, requireFreshSignIn } from "../auth/guards";
import { HttpError, notFound } from "../http";
import { findCycle, latestForm } from "./cycles";
import { addImportRoutes } from "./importPnms";
import { photoResponse } from "./photos";
import { eraseFromRooms } from "./roomCopies";

interface Row {
  id: string;
  cycle_id: string;
  person_id: string;
  email: string;
  name: string;
  preferred_name: string | null;
  photo_id: string | null;
  form_version: number;
  answers: string;
  status: PnmStatus;
  source: "form" | "import";
  unconfirmed: number;
  events: number;
  created_at: number;
}

const SELECT = `SELECT pnm.*, person.email,
    (SELECT COUNT(*) FROM attendance WHERE attendance.pnm_id = pnm.id) AS events FROM pnm
  JOIN person ON person.chapter_id = pnm.chapter_id AND person.id = pnm.person_id`;

async function findPnm({ chapter }: Member, cycleId: string, id: string): Promise<Row> {
  const row = await env.DB.prepare(`${SELECT} WHERE pnm.chapter_id = ? AND pnm.cycle_id = ? AND pnm.id = ?`)
    .bind(chapter.id, cycleId, id)
    .first<Row>();
  if (!row) throw notFound();
  return row;
}

async function listPnms({ chapter }: Member, cycleId: string): Promise<Row[]> {
  const { results } = await env.DB.prepare(
    `${SELECT} WHERE pnm.chapter_id = ? AND pnm.cycle_id = ? ORDER BY pnm.name COLLATE NOCASE, pnm.id`,
  )
    .bind(chapter.id, cycleId)
    .all<Row>();
  return results;
}

function toRow({ chapter }: Member, row: Row, firstQuestion: Question | undefined): PnmRow {
  const answers = JSON.parse(row.answers) as Answers;
  return {
    id: row.id,
    name: row.name,
    preferredName: row.preferred_name,
    photoUrl: row.photo_id && `/api/chapters/${chapter.slug}/photos/${row.photo_id}`,
    summary: (firstQuestion && answers[firstQuestion.id]) ?? "",
    status: row.status,
    events: row.events,
    imported: row.source === "import",
    unconfirmed: row.unconfirmed === 1,
    createdAt: row.created_at,
  };
}

// Mounted at /cycles/:cycle/pnms, for chairs only.
export const pnms = new Hono<MemberEnv>();

addImportRoutes(pnms);

pnms.get("/", async (c) => {
  const member = c.get("member");
  const cycle = await findCycle(member, c.req.param("cycle")!);
  const { questions } = await latestForm(cycle.id);
  const rows = await listPnms(member, cycle.id);
  return c.json<PnmRow[]>(rows.map((row) => toRow(member, row, questions[0])));
});

pnms.get("/export", requireFreshSignIn, async (c) => {
  const member = c.get("member");
  const cycle = await findCycle(member, c.req.param("cycle")!);
  const rows = await listPnms(member, cycle.id);

  // One column per question ever asked this cycle, under its newest wording.
  const { results } = await env.DB.prepare(
    "SELECT questions FROM registration_form WHERE cycle_id = ? ORDER BY version",
  )
    .bind(cycle.id)
    .all<{ questions: string }>();
  const columns = new Map<string, string>();
  for (const { questions } of results) {
    for (const { id, label } of JSON.parse(questions) as Question[]) columns.set(id, label);
  }

  const { results: events } = await env.DB.prepare(
    `SELECT title, (SELECT json_group_array(pnm_id) FROM attendance WHERE attendance.event_id = event.id) AS came
     FROM event WHERE cycle_id = ? ORDER BY starts_at, created_at`,
  )
    .bind(cycle.id)
    .all<{ title: string; came: string }>();
  const attended = events.map(({ came }) => new Set(JSON.parse(came) as string[]));

  const csv = toCsv([
    ["Registered", "Status", "Name", "Goes by", "Email", ...columns.values(), ...events.map(({ title }) => title)],
    ...rows.map((row) => {
      const answers = JSON.parse(row.answers) as Answers;
      const registered = formatZoned(row.created_at, member.chapter.time_zone);
      const own = [...columns.keys()].map((id) => answers[id] ?? "");
      const came = attended.map((people) => (people.has(row.id) ? "Yes" : "No"));
      return [registered, row.status, row.name, row.preferred_name ?? "", row.email, ...own, ...came];
    }),
  ]);

  await auditEntry(member, "pnm.export", cycle.id).run();
  return c.body(csv, 200, { "Content-Type": "text/csv; charset=utf-8" });
});

pnms.get("/:pnm", async (c) => {
  const member = c.get("member");
  const row = await findPnm(member, c.req.param("cycle")!, c.req.param("pnm"));
  const form = await env.DB.prepare("SELECT questions FROM registration_form WHERE cycle_id = ? AND version = ?")
    .bind(row.cycle_id, row.form_version)
    .first<{ questions: string }>();
  const questions = JSON.parse(form?.questions ?? "[]") as Question[];
  const answers = JSON.parse(row.answers) as Answers;

  const { results: attended } = await env.DB.prepare(
    `SELECT title, at FROM attendance JOIN event ON event.id = attendance.event_id
     WHERE attendance.pnm_id = ? ORDER BY starts_at`,
  )
    .bind(row.id)
    .all<{ title: string; at: number }>();

  return c.json<PnmDetail>({
    ...toRow(member, row, questions[0]),
    email: row.email,
    answers: questions.map(({ id, label, audience }) => ({ label, audience, answer: answers[id] ?? "" })),
    attended,
  });
});

// Erases one person from this cycle: registration, photo, sign-ins and any submission still waiting for a code.
pnms.delete("/:pnm", requireFreshSignIn, async (c) => {
  const member = c.get("member");
  const row = await findPnm(member, c.req.param("cycle")!, c.req.param("pnm"));
  const scope = [row.cycle_id, row.email] as const;

  const stillInRoom = (error: unknown) => {
    console.error("Not erased from a room", error instanceof Error ? error.message : "unknown");
    return new HttpError(
      503,
      "room_busy",
      "We couldn't remove them from a voting room, so they aren't erased yet. Try again.",
    );
  };

  // Rooms go first, so the chair is never told someone is erased when a room still has them.
  try {
    await eraseFromRooms(row.id);
  } catch (error) {
    throw stillInRoom(error);
  }

  const { results: photos } = await env.DB.prepare(
    `SELECT id, r2_key FROM photo WHERE chapter_id = ?1 AND (id = ?2 OR id IN
       (SELECT photo_id FROM pending_registration WHERE cycle_id = ?3 AND email = ?4))`,
  )
    .bind(member.chapter.id, row.photo_id, ...scope)
    .all<{ id: string; r2_key: string }>();

  // Files go first. If the database step then fails, trying again finishes the job.
  if (photos.length > 0) await env.PHOTOS.delete(photos.map(({ r2_key }) => r2_key));

  try {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM pnm_code WHERE cycle_id = ? AND email = ?").bind(...scope),
      env.DB.prepare("DELETE FROM pending_registration WHERE cycle_id = ? AND email = ?").bind(...scope),
      env.DB.prepare("DELETE FROM pnm WHERE chapter_id = ? AND id = ?").bind(member.chapter.id, row.id),
      ...photos.map(({ id }) => env.DB.prepare("DELETE FROM photo WHERE id = ?").bind(id)),
      env.DB.prepare(
        "DELETE FROM person WHERE id = ?1 AND user_id IS NULL AND NOT EXISTS (SELECT 1 FROM pnm WHERE person_id = ?1)",
      ).bind(row.person_id),
      auditEntry(member, "pnm.erase", row.id),
    ]);
  } catch (error) {
    // A room was started with them since. The database refuses, and nothing in this batch is kept.
    if (error instanceof Error && error.message.includes("FOREIGN KEY")) throw stillInRoom(error);
    throw error;
  }
  return c.body(null, 204);
});

// Photos members may see. The chapter comes from the caller's membership.
export async function chapterPhoto({ chapter }: Member, id: string): Promise<Response> {
  return photoResponse(
    await env.DB.prepare(
      `SELECT r2_key, content_type FROM photo WHERE chapter_id = ?1 AND id = ?2
       AND EXISTS (SELECT 1 FROM pnm WHERE pnm.photo_id = ?2)`,
    )
      .bind(chapter.id, id)
      .first<{ r2_key: string; content_type: string }>(),
  );
}
