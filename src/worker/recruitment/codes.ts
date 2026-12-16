import { env, waitUntil } from "cloudflare:workers";
import { Hono } from "hono";
import { setCookie } from "hono/cookie";
import { z } from "zod";
import type { CodeSent, Verified } from "../../shared/api";
import { CHECK_IN_MARGIN_MS } from "../../shared/events";
import { generateKey } from "../code";
import { hmac, randomCode, sameDigest, sha256 } from "../crypto";
import { registrationEmail, sendEmail } from "../email";
import { HttpError, readJson } from "../http";
import {
  releaseSend,
  reserveSend,
  type Send,
  type SendCheck,
  reserveChapterSend,
  releaseChapterSend,
} from "../sendLimits";
import { checkInStatements, PNM_BY_EMAIL } from "./attendance";
import type { EventRow } from "./events";

const CODE_LIFE_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
// Closing the cycle ends these sooner.
const PNM_SESSION_MS = 180 * 24 * 60 * 60 * 1000;

export const PNM_COOKIE = "ballot_pnm";

interface CodeRow {
  id: string;
  chapter_id: string;
  cycle_id: string;
  email: string;
  pending_id: string | null;
  code_hash: string;
  attempts: number;
  expires_at: number;
}

interface CodeFor {
  chapterId: string;
  cycleId: string;
  email: string;
  pendingId: string | null;
}

const hashCode = (id: string, code: string) => hmac(env.CODE_SECRET, `${id}:${code}`);

// Turns a refused send into the message the PNM sees.
export function requireSend(check: SendCheck) {
  if (check === "too_soon") throw new HttpError(429, "too_soon", "Wait a minute before asking for another code.");
  if (check === "too_many") {
    throw new HttpError(429, "too_many", "That's the most codes one email can get in a day. Try again tomorrow.");
  }
  if (check === "chapter_cap") {
    throw new HttpError(
      503,
      "email_cap",
      "We can't send more codes today. Try again tomorrow, or contact the chapter.",
    );
  }
}

// Builds the insert for a new code. The caller runs it, so it can share a batch with the submission it belongs to.
export async function newCode({ chapterId, cycleId, email, pendingId }: CodeFor) {
  const id = crypto.randomUUID();
  const code = randomCode();
  const insert = env.DB.prepare(
    `INSERT INTO pnm_code (id, chapter_id, cycle_id, email, pending_id, code_hash, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, chapterId, cycleId, email, pendingId, await hashCode(id, code), Date.now() + CODE_LIFE_MS);
  return { id, code, insert };
}

// Limits are counted per chapter, so codes from one can't use up someone's day at another.
export const sendFor = (chapterId: string, email: string, network: string | undefined, counted: boolean): Send => ({
  address: `${chapterId}:${email}`,
  network,
  ...(counted && { chapterId }),
});

async function emailCode(chapterId: string, email: string, code: string) {
  const chapter = await env.DB.prepare("SELECT name FROM chapter WHERE id = ?")
    .bind(chapterId)
    .first<{ name: string }>();
  await sendEmail({ to: email, ...registrationEmail(chapter!.name, code) });
}

// Sends a submission's code. If that fails, the code stops working and the send isn't counted.
export async function sendCode(send: Send, id: string, chapterId: string, email: string, code: string) {
  try {
    await emailCode(chapterId, email, code);
  } catch (error) {
    console.error("Registration email failed", error instanceof Error ? error.message : "unknown");
    await env.DB.prepare("UPDATE pnm_code SET attempts = ? WHERE id = ?").bind(MAX_ATTEMPTS, id).run();
    await releaseSend(send);
    throw new HttpError(502, "email_failed", "We couldn't send your code. Try again.");
  }
}

// False for someone let in at an event who hasn't confirmed their email. They may have mistyped it, so signing in
// with that address must not show its real owner their details.
const OWN_DETAILS = "NOT (pnm.unconfirmed = 1 AND pnm.source = 'form')";

// Sends a sign-in code only if the email is registered, after the response, so neither the answer nor its
// timing says which.
export function sendIfRegistered({ chapterId, cycleId, email }: CodeFor, code: string) {
  const send = async () => {
    const registered = await env.DB.prepare(
      `SELECT 1 FROM pnm JOIN person ON person.id = pnm.person_id
       WHERE pnm.cycle_id = ? AND person.chapter_id = ? AND person.email = ? AND ${OWN_DETAILS}`,
    )
      .bind(cycleId, chapterId, email)
      .first();
    if (!registered) return;
    // Counted here, because the reply can't say that only registered emails use up the day.
    if (!(await reserveChapterSend(chapterId))) throw new Error("the chapter's daily limit is used up");
    try {
      await emailCode(chapterId, email, code);
    } catch (error) {
      await releaseChapterSend(chapterId);
      throw error;
    }
  };
  waitUntil(
    send().catch((error: unknown) => {
      console.error("Registration email failed", error instanceof Error ? error.message : "unknown");
    }),
  );
}

export const codes = new Hono();

codes.post("/:code/resend", async (c) => {
  const row = await env.DB.prepare("SELECT * FROM pnm_code WHERE id = ?").bind(c.req.param("code")).first<CodeRow>();
  if (!row) throw new HttpError(404, "code_expired", "That code has expired. Go back and start again.");

  // A code sent just before the deadline still works, but asking for more can't extend it.
  if (row.pending_id) {
    const open = await env.DB.prepare(
      `SELECT 1 FROM pending_registration p JOIN cycle ON cycle.id = p.cycle_id LEFT JOIN event ON event.id = p.event_id
       WHERE p.id = ?1 AND closed_at IS NULL AND (deadline_at > ?2 OR event.ends_at + ?3 > ?2)`,
    )
      .bind(row.pending_id, Date.now() - CODE_LIFE_MS, CHECK_IN_MARGIN_MS)
      .first();
    if (!open) throw new HttpError(403, "closed", "Registration has closed.");
  }
  const send = sendFor(row.chapter_id, row.email, c.req.header("CF-Connecting-IP"), row.pending_id !== null);
  requireSend(await reserveSend(send));

  const code = randomCode();
  await env.DB.prepare("UPDATE pnm_code SET code_hash = ?, attempts = 0, expires_at = ? WHERE id = ?")
    .bind(await hashCode(row.id, code), Date.now() + CODE_LIFE_MS, row.id)
    .run();

  if (row.pending_id) await sendCode(send, row.id, row.chapter_id, row.email, code);
  else {
    const { chapter_id: chapterId, cycle_id: cycleId, email } = row;
    sendIfRegistered({ chapterId, cycleId, email, pendingId: null }, code);
  }
  return c.json<CodeSent>({ codeId: row.id });
});

// Checks a code. The right one turns a waiting submission into a PNM and signs this browser in.
codes.post("/:code/verify", async (c) => {
  const { code } = await readJson(c, z.object({ code: z.string().regex(/^\d{6}$/, "Enter the six digits.") }));
  const id = c.req.param("code");
  const now = Date.now();

  // Counted before comparing and in one statement, so parallel guesses can't pass the limit.
  const row = await env.DB.prepare(
    "UPDATE pnm_code SET attempts = attempts + 1 WHERE id = ? AND attempts < ? AND expires_at > ? RETURNING *",
  )
    .bind(id, MAX_ATTEMPTS, now)
    .first<CodeRow>();
  if (!row) throw new HttpError(400, "code_expired", "That code has expired or had too many tries. Send a new one.");
  if (!sameDigest(await hashCode(id, code), row.code_hash)) {
    throw new HttpError(400, "wrong_code", "That code isn't right. Check the newest email.");
  }

  const token = generateKey();
  const pnmId = crypto.randomUUID();
  const { chapter_id: chapterId, cycle_id: cycleId, email, pending_id: pendingId } = row;

  const event = pendingId
    ? await env.DB.prepare(
        "SELECT event.* FROM pending_registration p JOIN event ON event.id = p.event_id WHERE p.id = ?",
      )
        .bind(pendingId)
        .first<EventRow>()
    : null;

  const confirmed = pendingId
    ? [
        env.DB.prepare(
          `INSERT INTO person (id, chapter_id, email, email_verified_at, created_at) VALUES (?1, ?2, ?3, ?4, ?4)
           ON CONFLICT (chapter_id, email) DO UPDATE SET email_verified_at = COALESCE(email_verified_at, ?4)`,
        ).bind(crypto.randomUUID(), chapterId, email, now),
        // Someone who already registered keeps that registration, whatever this submission said. Details nobody has
        // confirmed, from an import or a helper, give way to the ones this person sent themselves.
        env.DB.prepare(
          `INSERT INTO pnm (id, chapter_id, cycle_id, person_id, name, preferred_name, photo_id, form_version, answers,
                            created_at, updated_at)
           SELECT ?1, p.chapter_id, p.cycle_id, person.id, p.name, p.preferred_name, p.photo_id, p.form_version, p.answers,
                  ?2, ?2
           FROM pending_registration p
           JOIN person ON person.chapter_id = p.chapter_id AND person.email = p.email
           WHERE p.id = ?3
           ON CONFLICT (cycle_id, person_id) DO UPDATE SET
             name = excluded.name, preferred_name = excluded.preferred_name, photo_id = excluded.photo_id,
             form_version = excluded.form_version, answers = excluded.answers, source = 'form', unconfirmed = 0,
             updated_at = ?2
           WHERE pnm.unconfirmed = 1
           RETURNING id AS pnm_id`,
        ).bind(pnmId, now, pendingId),
        // Checked in even if the event ended while they waited for the email.
        ...(event ? checkInStatements(event, email, { method: "code" }, PNM_BY_EMAIL) : []),
      ]
    : [
        env.DB.prepare(
          "UPDATE person SET email_verified_at = COALESCE(email_verified_at, ?) WHERE chapter_id = ? AND email = ?",
        ).bind(now, chapterId, email),
        env.DB.prepare(
          `UPDATE pnm SET unconfirmed = 0 WHERE cycle_id = ?2 AND source = 'import' AND ${PNM_BY_EMAIL}`,
        ).bind(email, cycleId),
      ];

  const results = await env.DB.batch<{ pnm_id: string }>([
    ...confirmed,
    env.DB.prepare("DELETE FROM pnm_code WHERE id = ?").bind(id),
    ...(pendingId ? [env.DB.prepare("DELETE FROM pending_registration WHERE id = ?").bind(pendingId)] : []),
    env.DB.prepare(
      `INSERT INTO pnm_session (token_hash, chapter_id, cycle_id, pnm_id, expires_at)
       SELECT ?1, pnm.chapter_id, pnm.cycle_id, pnm.id, ?2
       FROM pnm JOIN person ON person.chapter_id = pnm.chapter_id AND person.id = pnm.person_id
       WHERE pnm.cycle_id = ?3 AND person.email = ?4 AND ${OWN_DETAILS}
       RETURNING pnm_id`,
    ).bind(await sha256(token), now + PNM_SESSION_MS, cycleId, email),
  ]);

  const signedInAs = results.at(-1)?.results[0]?.pnm_id;
  if (!signedInAs) throw new HttpError(400, "code_expired", "That code has expired. Go back and start again.");

  // Only sent to this cycle's own routes, so it can't be mistaken for anything else.
  setCookie(c, PNM_COOKIE, token, {
    path: `/api/pnm/${cycleId}`,
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax",
    maxAge: PNM_SESSION_MS / 1000,
  });
  return c.json<Verified>({ cycleId, existing: pendingId !== null && !results[1]?.results[0] });
});
