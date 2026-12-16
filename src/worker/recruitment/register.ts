import { env } from "cloudflare:workers";
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie } from "hono/cookie";
import { z } from "zod";
import type { CodeSent, EventSignUp, MyRegistration, PnmStatus, PublicEvent, PublicForm } from "../../shared/api";
import {
  type Answers,
  checkAnswers,
  cycleState,
  MAX_PERSON_NAME,
  MAX_PHOTO_BYTES,
  type Question,
} from "../../shared/registration";
import { checkInState } from "../../shared/events";
import { formatZoned } from "../../shared/time";
import { sha256 } from "../crypto";
import { emailInput, HttpError, notFound, readJson, readUpload } from "../http";
import { siteOrigins } from "../origins";
import { reserveSend } from "../sendLimits";
import { checkIn, eventTimes, requireCheckInOpen } from "./attendance";
import { newCode, PNM_COOKIE, requireSend, sendCode, sendFor, sendIfRegistered } from "./codes";
import { type CycleRow, cycleTimes, latestForm } from "./cycles";
import { eventByToken, type EventRow } from "./events";
import { erasePhoto, photoResponse, readPhoto, storePhoto } from "./photos";
import { checkTurnstile } from "./turnstile";

// The photo plus generous room for the answers.
const MAX_UPLOAD_BYTES = MAX_PHOTO_BYTES + 500_000;

// Unconfirmed sign-ups one event may hold. A large chapter expects 500 PNMs in a whole cycle.
const MAX_WAITING = 500;

const details = z.object({
  name: z.string().trim().min(1, "Enter your name.").max(MAX_PERSON_NAME),
  preferredName: z
    .string()
    .trim()
    .max(MAX_PERSON_NAME)
    .transform((value) => value || null),
  answers: z.record(z.string(), z.string()),
  formVersion: z.number().int(),
});
const submission = details.extend({ email: emailInput, turnstile: z.string().max(4_000) });

type CycleWithChapter = CycleRow & {
  chapter_name: string;
  contact_name: string;
  contact_email: string;
  time_zone: string;
  member_word: string;
};

const CYCLE_SQL = `SELECT cycle.*, chapter.name AS chapter_name, chapter.contact_name, chapter.contact_email,
  chapter.time_zone, chapter.member_word FROM cycle JOIN chapter ON chapter.id = cycle.chapter_id`;

function publicInfo(cycle: CycleWithChapter): Pick<PublicForm, "chapter" | "cycle"> {
  return {
    chapter: {
      name: cycle.chapter_name,
      contactName: cycle.contact_name,
      contactEmail: cycle.contact_email,
      timeZone: cycle.time_zone,
      memberWord: cycle.member_word,
    },
    cycle: {
      id: cycle.id,
      name: cycle.name,
      opensAt: cycle.opens_at,
      deadlineAt: cycle.deadline_at,
      state: cycleState(cycleTimes(cycle), Date.now()),
    },
  };
}

function requireOpen(cycle: CycleWithChapter) {
  const state = cycleState(cycleTimes(cycle), Date.now());
  if (state === "upcoming") {
    throw new HttpError(403, "not_open", `Registration opens ${formatZoned(cycle.opens_at, cycle.time_zone)}.`);
  }
  if (state === "closed") {
    const when = formatZoned(cycle.deadline_at, cycle.time_zone);
    throw new HttpError(403, "closed", `Registration closed ${when}. Questions? Email ${cycle.contact_email}.`);
  }
}

async function questionsIn(cycleId: string, version: number): Promise<Question[] | null> {
  const row = await env.DB.prepare("SELECT questions FROM registration_form WHERE cycle_id = ? AND version = ?")
    .bind(cycleId, version)
    .first<{ questions: string }>();
  return row && (JSON.parse(row.questions) as Question[]);
}

// The questions the PNM was looking at, even if a chair has saved a newer version since.
async function checkForm(cycleId: string, version: number, raw: Record<string, string>) {
  const questions = await questionsIn(cycleId, version);
  if (!questions) throw new HttpError(400, "bad_request", "That form doesn't exist. Reload the page.");

  const { answers, problems } = checkAnswers(questions, raw);
  if (Object.keys(problems).length > 0) {
    throw new HttpError(400, "bad_answers", "Some answers need another look.", problems);
  }
  return { questions, answers };
}

// Mounted at /apply.
export const apply = new Hono();

async function cycleByToken(token: string): Promise<CycleWithChapter> {
  const cycle = await env.DB.prepare(`${CYCLE_SQL} WHERE apply_token = ?`)
    .bind(token.toUpperCase())
    .first<CycleWithChapter>();
  if (!cycle) throw notFound();
  return cycle;
}

// For the page where a PNM comes back, which has no form to carry the key.
apply.get("/site-key", (c) => c.json({ turnstileSiteKey: env.TURNSTILE_SITE_KEY }));

apply.get("/:token", async (c) => {
  const cycle = await cycleByToken(c.req.param("token"));
  return c.json<PublicForm>({
    ...publicInfo(cycle),
    form: await latestForm(cycle.id),
    turnstileSiteKey: env.TURNSTILE_SITE_KEY,
  });
});

apply.post("/:token", async (c) => {
  const cycle = await cycleByToken(c.req.param("token"));
  requireOpen(cycle);
  return holdSubmission(c, cycle, null);
});

// Sign-ups at an event are kept without an email, so the daily email limit doesn't bound how many are stored.
async function requireRoom(event: EventRow) {
  const { waiting } = (await env.DB.prepare("SELECT COUNT(*) AS waiting FROM pending_registration WHERE event_id = ?")
    .bind(event.id)
    .first<{ waiting: number }>())!;
  if (waiting >= MAX_WAITING) {
    throw new HttpError(503, "busy", "Too many people are signing up right now. Ask someone at the check-in table.");
  }
}

// Holds a submission and emails its code. The answer never says whether the email has registered before.
// At an event, the submission is kept even when the email can't go out, because a helper can let the person in.
async function holdSubmission(c: Context, cycle: CycleWithChapter, event: EventRow | null): Promise<Response> {
  const { data, photo } = await readUpload(c, submission, MAX_UPLOAD_BYTES);
  if (!photo) throw new HttpError(400, "bad_answers", "Add a photo.", { photo: "Add a photo of yourself." });
  const { answers } = await checkForm(cycle.id, data.formVersion, data.answers);
  const checkedPhoto = await readPhoto(photo);
  await checkTurnstile(data.turnstile, c.req.header("CF-Connecting-IP"));
  const send = sendFor(cycle.chapter_id, data.email, c.req.header("CF-Connecting-IP"), true);
  if (event) await requireRoom(event);
  const reserved = await reserveSend({ ...send, keepWhenCapped: event !== null });
  if (!(event && reserved === "chapter_cap")) requireSend(reserved);

  const photoId = await storePhoto(cycle.chapter_id, checkedPhoto);
  const pendingId = crypto.randomUUID();
  // Every code allows five guesses, so none is made unless its email was counted.
  const code =
    reserved === "ok"
      ? await newCode({ chapterId: cycle.chapter_id, cycleId: cycle.id, email: data.email, pendingId })
      : null;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO pending_registration (id, chapter_id, cycle_id, email, name, preferred_name, photo_id, form_version,
                                         answers, event_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      pendingId,
      cycle.chapter_id,
      cycle.id,
      data.email,
      data.name,
      data.preferredName,
      photoId,
      data.formVersion,
      JSON.stringify(answers),
      event?.id ?? null,
      Date.now(),
    ),
    ...(code ? [code.insert] : []),
  ]);
  if (!code) return c.json<EventSignUp>({ codeId: null, emailed: false }, 201);

  try {
    await sendCode(send, code.id, cycle.chapter_id, data.email, code.code);
  } catch (error) {
    if (!event) throw error;
    return c.json<EventSignUp>({ codeId: code.id, emailed: false }, 201);
  }
  return c.json<CodeSent | EventSignUp>(event ? { codeId: code.id, emailed: true } : { codeId: code.id }, 201);
}

// Mounted at /events. What the code by the door opens, for anyone who scans it.
export const publicEvents = new Hono();

async function cycleOf(event: EventRow): Promise<CycleWithChapter> {
  return (await env.DB.prepare(`${CYCLE_SQL} WHERE cycle.id = ?`).bind(event.cycle_id).first<CycleWithChapter>())!;
}

// Registers someone new at the door. The event's hours decide, not the cycle's dates.
publicEvents.post("/:token/register", async (c) => {
  const event = await eventByToken(c.req.param("token"));
  const cycle = await cycleOf(event);
  requireCheckInOpen(event);
  if (cycle.closed_at !== null) requireOpen(cycle);
  return holdSubmission(c, cycle, event);
});

publicEvents.get("/:token", async (c) => {
  const event = await eventByToken(c.req.param("token"));
  const cycle = await cycleOf(event);
  const info = publicInfo(cycle);
  const state = checkInState(eventTimes(event), Date.now());

  return c.json<PublicEvent>({
    ...info,
    event: {
      id: event.id,
      cycleId: event.cycle_id,
      title: event.title,
      description: event.description,
      place: event.place,
      startsAt: event.starts_at,
      endsAt: event.ends_at,
    },
    checkIn: state,
    applyUrl: info.cycle.state === "open" ? `${siteOrigins()[0]}/apply/${cycle.apply_token}` : null,
    form: state === "open" && cycle.closed_at === null ? await latestForm(cycle.id) : null,
    turnstileSiteKey: env.TURNSTILE_SITE_KEY,
  });
});

// Mounted at /pnm. A PNM's own registration, reached with the cookie their code gave them.
export const mine = new Hono();

interface MyRow {
  id: string;
  name: string;
  preferred_name: string | null;
  photo_id: string | null;
  answers: string;
  form_version: number;
  status: PnmStatus;
  email: string;
}

async function myRegistration(cycleId: string, token: string | undefined) {
  const signedOut = () => new HttpError(401, "signed_out", "Enter your email to see your registration.");
  if (!token) throw signedOut();

  const cycle = await env.DB.prepare(`${CYCLE_SQL} WHERE cycle.id = ? AND cycle.closed_at IS NULL`)
    .bind(cycleId)
    .first<CycleWithChapter>();
  const pnm = await env.DB.prepare(
    `SELECT pnm.*, person.email FROM pnm_session
     JOIN pnm ON pnm.id = pnm_session.pnm_id JOIN person ON person.id = pnm.person_id
     WHERE token_hash = ? AND pnm_session.cycle_id = ? AND expires_at > ?`,
  )
    .bind(await sha256(token), cycleId, Date.now())
    .first<MyRow>();
  if (!cycle || !pnm) throw signedOut();
  return { cycle, pnm };
}

async function myEvents(cycleId: string, pnmId: string): Promise<MyRegistration["events"]> {
  const { results } = await env.DB.prepare(
    `SELECT event.id, title, description, place, starts_at AS startsAt, ends_at AS endsAt, attendance.at AS checkedInAt
     FROM event LEFT JOIN attendance ON attendance.event_id = event.id AND attendance.pnm_id = ?
     WHERE event.cycle_id = ? ORDER BY starts_at, event.created_at`,
  )
    .bind(pnmId, cycleId)
    .all<MyRegistration["events"][number]>();
  return results;
}

// Emails a code for coming back on another device. The answer is the same for an email that isn't registered.
mine.post("/:cycle/code", async (c) => {
  const body = await readJson(c, z.object({ email: emailInput, turnstile: z.string().max(4_000) }));
  const cycle = await env.DB.prepare("SELECT id, chapter_id FROM cycle WHERE id = ? AND closed_at IS NULL")
    .bind(c.req.param("cycle"))
    .first<{ id: string; chapter_id: string }>();
  if (!cycle) throw notFound();

  await checkTurnstile(body.turnstile, c.req.header("CF-Connecting-IP"));
  requireSend(await reserveSend(sendFor(cycle.chapter_id, body.email, c.req.header("CF-Connecting-IP"), false)));

  const target = { chapterId: cycle.chapter_id, cycleId: cycle.id, email: body.email, pendingId: null };
  const code = await newCode(target);
  await code.insert.run();
  sendIfRegistered(target, code.code);
  return c.json<CodeSent>({ codeId: code.id }, 201);
});

mine.get("/:cycle", async (c) => {
  const { cycle, pnm } = await myRegistration(c.req.param("cycle"), getCookie(c, PNM_COOKIE));
  return c.json<MyRegistration>({
    ...publicInfo(cycle),
    form: await latestForm(cycle.id),
    answered: (await questionsIn(cycle.id, pnm.form_version)) ?? [],
    pnm: {
      name: pnm.name,
      preferredName: pnm.preferred_name,
      email: pnm.email,
      // The id changes with the photo, so the browser never shows an old one.
      photoUrl: pnm.photo_id && `/api/pnm/${cycle.id}/photo?v=${pnm.photo_id}`,
      answers: JSON.parse(pnm.answers) as Answers,
      status: pnm.status,
    },
    events: await myEvents(cycle.id, pnm.id),
  });
});

mine.get("/:cycle/photo", async (c) => {
  const { pnm } = await myRegistration(c.req.param("cycle"), getCookie(c, PNM_COOKIE));
  return photoResponse(
    await env.DB.prepare("SELECT r2_key, content_type FROM photo WHERE id = ?")
      .bind(pnm.photo_id)
      .first<{ r2_key: string; content_type: string }>(),
  );
});

// Changes answers until the deadline.
mine.put("/:cycle", async (c) => {
  const { cycle, pnm } = await myRegistration(c.req.param("cycle"), getCookie(c, PNM_COOKIE));
  requireOpen(cycle);

  const { data, photo } = await readUpload(c, details, MAX_UPLOAD_BYTES);
  const { questions, answers } = await checkForm(cycle.id, data.formVersion, data.answers);
  // Keeps answers to questions a chair has since removed, which this form couldn't show.
  const removed = Object.entries(JSON.parse(pnm.answers) as Answers).filter(
    ([id]) => !questions.some((question) => question.id === id),
  );
  const allAnswers = { ...Object.fromEntries(removed), ...answers };
  const photoId = photo ? await storePhoto(cycle.chapter_id, await readPhoto(photo)) : pnm.photo_id;

  await env.DB.prepare(
    `UPDATE pnm SET name = ?, preferred_name = ?, photo_id = ?, form_version = ?, answers = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(data.name, data.preferredName, photoId, data.formVersion, JSON.stringify(allAnswers), Date.now(), pnm.id)
    .run();
  if (photo && pnm.photo_id) await erasePhoto(pnm.photo_id);
  return c.json({ ok: true });
});

// Withdrawing is always allowed. Coming back is allowed until the deadline.
mine.post("/:cycle/status", async (c) => {
  const { cycle, pnm } = await myRegistration(c.req.param("cycle"), getCookie(c, PNM_COOKIE));
  const { withdrawn } = await readJson(c, z.object({ withdrawn: z.boolean() }));
  if (!withdrawn) requireOpen(cycle);

  await env.DB.prepare("UPDATE pnm SET status = ?, updated_at = ? WHERE id = ?")
    .bind(withdrawn ? "withdrawn" : "registered", Date.now(), pnm.id)
    .run();
  return c.json({ ok: true });
});

// Here rather than under /events, because the PNM's cookie is only sent to this path.
mine.post("/:cycle/check-in", async (c) => {
  const { cycle, pnm } = await myRegistration(c.req.param("cycle"), getCookie(c, PNM_COOKIE));
  const body = await readJson(c, z.object({ event: z.string().max(64), rejoin: z.boolean().optional() }));
  const event = await eventByToken(body.event);
  if (event.cycle_id !== cycle.id) throw notFound();
  requireCheckInOpen(event);
  return c.json(await checkIn(event, pnm.id, { method: "code" }, body.rejoin ?? false));
});

mine.post("/:cycle/sign-out", async (c) => {
  const token = getCookie(c, PNM_COOKIE);
  if (token) {
    await env.DB.prepare("DELETE FROM pnm_session WHERE token_hash = ?")
      .bind(await sha256(token))
      .run();
  }
  deleteCookie(c, PNM_COOKIE, { path: `/api/pnm/${c.req.param("cycle")}` });
  return c.json({ ok: true });
});
