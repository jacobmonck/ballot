import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { z } from "zod";
import type { ChapterInfo, ChapterRole, Me } from "../../shared/api";
import { auth, sendSignInCode } from "../auth/auth";
import { type MemberEnv, requireMember, requireSignIn } from "../auth/guards";
import { sha256 } from "../crypto";
import { emailInput, HttpError, readJson } from "../http";

export const account = new Hono<MemberEnv>();

// Better Auth has many more endpoints. Only the ones the app uses are reachable.
for (const path of ["/auth/sign-in/email-otp", "/auth/sign-out"]) {
  account.post(path, (c) => auth().handler(c.req.raw));
}

// Asks for a sign-in code. Replaces Better Auth's own endpoint, which creates a code for every request.
account.post("/auth/code", async (c) => {
  const { email } = await readJson(c, z.object({ email: emailInput }));
  sendSignInCode(email, c.req.header("CF-Connecting-IP"));
  return c.json({ ok: true });
});

account.get("/me", async (c) => {
  // Passes on the renewed cookie, so someone who keeps using Ballot stays signed in.
  const { headers, response } = await auth().api.getSession({ headers: c.req.raw.headers, returnHeaders: true });
  if (!response) throw new HttpError(401, "signed_out", "Sign in to continue.");
  for (const cookie of headers.getSetCookie()) c.header("Set-Cookie", cookie, { append: true });

  const { results } = await env.DB.prepare(
    `SELECT chapter.slug, chapter.name,
            (SELECT json_group_array(role) FROM membership_role WHERE membership_id = membership.id) AS roles
     FROM membership JOIN chapter ON chapter.id = membership.chapter_id
     WHERE membership.user_id = ? AND membership.status = 'active' ORDER BY chapter.name`,
  )
    .bind(response.user.id)
    .all<{ slug: string; name: string; roles: string }>();

  return c.json<Me>({
    email: response.user.email,
    chapters: results.map((row) => ({ ...row, roles: JSON.parse(row.roles) as ChapterRole[] })),
  });
});

// Turns an invitation into a membership for the signed-in person, if it was sent to their verified email.
account.post("/invitations/accept", async (c) => {
  const { user } = await requireSignIn(c.req.raw.headers);
  const { token } = await readJson(c, z.object({ token: z.string().min(20).max(200) }));

  const hash = await sha256(token);
  const now = Date.now();
  // Each statement repeats the conditions, because an UPDATE that matches nothing doesn't stop the batch.
  const valid = "token_hash = ?1 AND status = 'pending' AND expires_at > ?2 AND email = ?3";
  const args = [hash, now, user.email.toLowerCase()] as const;

  const [, , , accepted] = await env.DB.batch<{ chapter_id: string }>([
    // Someone coming back gets only the roles in this invitation, not the ones they had before.
    env.DB.prepare(
      `DELETE FROM membership_role WHERE membership_id IN (
         SELECT membership.id FROM membership
         JOIN invitation ON invitation.chapter_id = membership.chapter_id
         WHERE membership.user_id = ?4 AND membership.status != 'active'
           AND ${valid.replaceAll("status", "invitation.status")})`,
    ).bind(...args, user.id),
    env.DB.prepare(
      `INSERT INTO membership (id, chapter_id, user_id, display_name, status, created_at)
       SELECT ?4, chapter_id, ?5, name, 'active', ?2 FROM invitation WHERE ${valid}
       ON CONFLICT (chapter_id, user_id) DO UPDATE SET status = 'active', ended_at = NULL`,
    ).bind(...args, crypto.randomUUID(), user.id),
    env.DB.prepare(
      `INSERT INTO membership_role (chapter_id, membership_id, role)
       SELECT membership.chapter_id, membership.id, role.value
       FROM invitation
       JOIN membership ON membership.chapter_id = invitation.chapter_id AND membership.user_id = ?4
       JOIN json_each(invitation.roles) AS role
       WHERE ${valid.replaceAll("status", "invitation.status")}
       ON CONFLICT DO NOTHING`,
    ).bind(...args, user.id),
    env.DB.prepare(`UPDATE invitation SET status = 'accepted' WHERE ${valid} RETURNING chapter_id`).bind(...args),
  ]);

  const chapterId = accepted?.results[0]?.chapter_id;
  if (!chapterId) {
    throw new HttpError(
      404,
      "bad_invitation",
      `This invitation has expired, was already used, or isn't for ${user.email}.`,
    );
  }
  const chapter = await env.DB.prepare("SELECT slug FROM chapter WHERE id = ?")
    .bind(chapterId)
    .first<{ slug: string }>();
  return c.json({ slug: chapter!.slug });
});

account.get("/chapters/:chapter", requireMember, (c) => {
  const { chapter, roles } = c.get("member");
  return c.json<ChapterInfo>({
    slug: chapter.slug,
    name: chapter.name,
    memberWord: chapter.member_word,
    timeZone: chapter.time_zone,
    roles,
  });
});
