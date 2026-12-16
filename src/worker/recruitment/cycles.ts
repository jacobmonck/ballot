import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { z } from "zod";
import type { CycleDetail, CycleInfo, FormInfo } from "../../shared/api";
import {
  cycleState,
  MAX_HELP,
  MAX_LABEL,
  MAX_OPTION,
  MAX_OPTIONS,
  MAX_QUESTIONS,
  type Question,
  startingQuestions,
} from "../../shared/registration";
import { auditEntry } from "../audit";
import { type Member, type MemberEnv } from "../auth/guards";
import { generateRoomCode } from "../code";
import { HttpError, notFound, readJson } from "../http";
import { siteOrigins } from "../origins";
import { chapterSendsToday } from "../sendLimits";

export interface CycleRow {
  id: string;
  chapter_id: string;
  name: string;
  apply_token: string;
  opens_at: number;
  deadline_at: number;
  closed_at: number | null;
}

const cycleBody = z
  .object({
    name: z.string().trim().min(1, "Give the cycle a name.").max(80),
    opensAt: z.number().int().positive(),
    deadlineAt: z.number().int().positive(),
  })
  .refine(({ opensAt, deadlineAt }) => deadlineAt > opensAt, "The deadline must be after the opening time.");

const questionBody = z
  .object({
    id: z.string().min(1).max(64),
    label: z.string().trim().min(1, "Every question needs text.").max(MAX_LABEL),
    help: z.string().trim().max(MAX_HELP),
    type: z.enum(["short", "long", "choice"]),
    options: z.array(z.string().trim().min(1, "Options can't be blank.").max(MAX_OPTION)).max(MAX_OPTIONS),
    required: z.boolean(),
    audience: z.enum(["members", "chairs"]),
  })
  .transform((question) => (question.type === "choice" ? question : { ...question, options: [] }))
  .refine(
    ({ type, options }) => type !== "choice" || (options.length >= 2 && new Set(options).size === options.length),
    "A choice question needs at least two different options.",
  );

const formBody = z.object({
  baseVersion: z.number().int(),
  questions: z
    .array(questionBody)
    .max(MAX_QUESTIONS)
    .refine(
      (questions) => new Set(questions.map(({ id }) => id)).size === questions.length,
      "Question ids must differ.",
    ),
});

// Every lookup takes the chapter from the caller's membership, so an id from another chapter finds nothing.
export async function findCycle({ chapter }: Member, id: string): Promise<CycleRow> {
  const row = await env.DB.prepare("SELECT * FROM cycle WHERE chapter_id = ? AND id = ?")
    .bind(chapter.id, id)
    .first<CycleRow>();
  if (!row) throw notFound();
  return row;
}

export async function latestForm(cycleId: string): Promise<FormInfo> {
  const row = await env.DB.prepare(
    "SELECT version, questions FROM registration_form WHERE cycle_id = ? ORDER BY version DESC LIMIT 1",
  )
    .bind(cycleId)
    .first<{ version: number; questions: string }>();
  if (!row) throw notFound();
  return { version: row.version, questions: JSON.parse(row.questions) as Question[] };
}

export function cycleTimes(row: CycleRow) {
  return { opensAt: row.opens_at, deadlineAt: row.deadline_at, closedAt: row.closed_at };
}

function cycleInfo(row: CycleRow & { registered: number }): CycleInfo {
  return {
    id: row.id,
    name: row.name,
    applyUrl: `${siteOrigins()[0]}/apply/${row.apply_token}`,
    opensAt: row.opens_at,
    deadlineAt: row.deadline_at,
    state: cycleState(cycleTimes(row), Date.now()),
    registered: row.registered,
  };
}

const WITH_COUNT = `SELECT cycle.*, (SELECT COUNT(*) FROM pnm WHERE pnm.cycle_id = cycle.id AND status = 'registered')
  AS registered FROM cycle`;

async function cycleDetail(member: Member, id: string): Promise<CycleDetail> {
  const row = await env.DB.prepare(`${WITH_COUNT} WHERE chapter_id = ? AND id = ?`)
    .bind(member.chapter.id, id)
    .first<CycleRow & { registered: number }>();
  if (!row) throw notFound();

  return {
    cycle: cycleInfo(row),
    form: await latestForm(id),
    emails: { sent: await chapterSendsToday(member.chapter.id), cap: Number(env.EMAIL_DAILY_CAP) },
  };
}

export const cycles = new Hono<MemberEnv>();

cycles.get("/", async (c) => {
  const { results } = await env.DB.prepare(`${WITH_COUNT} WHERE chapter_id = ? ORDER BY opens_at DESC`)
    .bind(c.get("member").chapter.id)
    .all<CycleRow & { registered: number }>();
  return c.json<CycleInfo[]>(results.map(cycleInfo));
});

cycles.post("/", async (c) => {
  const member = c.get("member");
  const { name, opensAt, deadlineAt } = await readJson(c, cycleBody);
  const id = crypto.randomUUID();
  const now = Date.now();

  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO cycle (id, chapter_id, name, apply_token, opens_at, deadline_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      // Two room codes make a link short enough for a small QR code and far too long to guess.
    ).bind(id, member.chapter.id, name, generateRoomCode() + generateRoomCode(), opensAt, deadlineAt, now),
    env.DB.prepare(
      "INSERT INTO registration_form (id, chapter_id, cycle_id, version, questions, created_at) VALUES (?, ?, ?, 1, ?, ?)",
    ).bind(crypto.randomUUID(), member.chapter.id, id, JSON.stringify(startingQuestions(member.chapter.name)), now),
    auditEntry(member, "cycle.create", id),
  ]);
  return c.json(await cycleDetail(member, id), 201);
});

cycles.get("/:cycle", async (c) => c.json(await cycleDetail(c.get("member"), c.req.param("cycle"))));

cycles.put("/:cycle", async (c) => {
  const member = c.get("member");
  const { id } = await findCycle(member, c.req.param("cycle"));
  const { name, opensAt, deadlineAt } = await readJson(c, cycleBody);

  await env.DB.batch([
    env.DB.prepare("UPDATE cycle SET name = ?, opens_at = ?, deadline_at = ? WHERE chapter_id = ? AND id = ?").bind(
      name,
      opensAt,
      deadlineAt,
      member.chapter.id,
      id,
    ),
    auditEntry(member, "cycle.update", id),
  ]);
  return c.json(await cycleDetail(member, id));
});

// Saves the form as a new version. Earlier registrations keep the version they answered.
cycles.put("/:cycle/form", async (c) => {
  const member = c.get("member");
  const { id } = await findCycle(member, c.req.param("cycle"));
  const { baseVersion, questions } = await readJson(c, formBody);

  const saved = await env.DB.prepare(
    `INSERT INTO registration_form (id, chapter_id, cycle_id, version, questions, created_at)
     SELECT ?1, ?2, ?3, ?4 + 1, ?5, ?6
     WHERE (SELECT MAX(version) FROM registration_form WHERE cycle_id = ?3) = ?4
     ON CONFLICT DO NOTHING RETURNING version`,
  )
    .bind(crypto.randomUUID(), member.chapter.id, id, baseVersion, JSON.stringify(questions), Date.now())
    .first();
  if (!saved) throw new HttpError(409, "form_changed", "Someone else changed this form. Reload to see their version.");

  await auditEntry(member, "form.update", id).run();
  return c.json(await cycleDetail(member, id));
});
