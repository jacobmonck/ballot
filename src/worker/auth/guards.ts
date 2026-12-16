import { env } from "cloudflare:workers";
import { createMiddleware } from "hono/factory";
import type { ChapterRole } from "../../shared/api";
import { HttpError, notFound } from "../http";
import { auth } from "./auth";

const FRESH_MS = 15 * 60 * 1000;

export interface Chapter {
  id: string;
  slug: string;
  name: string;
  member_word: string;
  time_zone: string;
}

// What every chapter route knows about its caller. It comes from the database, never from the request.
export interface Member {
  chapter: Chapter;
  membershipId: string;
  roles: ChapterRole[];
  signedInAt: number;
}

export type MemberEnv = { Variables: { member: Member } };

export async function requireSignIn(headers: Headers) {
  const session = await auth().api.getSession({ headers });
  if (!session) throw new HttpError(401, "signed_out", "Sign in to continue.");
  return session;
}

// Loads the caller's active membership of the chapter in the route. Outsiders get the same 404 as a missing chapter.
export const requireMember = createMiddleware<MemberEnv>(async (c, next) => {
  const { session, user } = await requireSignIn(c.req.raw.headers);

  const row = await env.DB.prepare(
    `SELECT chapter.id, chapter.slug, chapter.name, chapter.member_word, chapter.time_zone, membership.id AS membership_id,
            (SELECT json_group_array(role) FROM membership_role
              WHERE membership_role.membership_id = membership.id) AS roles
     FROM membership JOIN chapter ON chapter.id = membership.chapter_id
     WHERE chapter.slug = ? AND membership.user_id = ? AND membership.status = 'active'`,
  )
    .bind(c.req.param("chapter"), user.id)
    .first<Chapter & { membership_id: string; roles: string }>();
  if (!row) throw notFound();

  const { membership_id, roles, ...chapter } = row;
  c.set("member", {
    chapter,
    membershipId: membership_id,
    roles: JSON.parse(roles) as ChapterRole[],
    signedInAt: new Date(session.createdAt).getTime(),
  });
  await next();
});

export const requireChair = createMiddleware<MemberEnv>(async (c, next) => {
  if (!c.get("member").roles.includes("chair")) {
    throw new HttpError(403, "forbidden", "Only recruitment chairs can do that.");
  }
  await next();
});

export const requireHelper = createMiddleware<MemberEnv>(async (c, next) => {
  const { roles } = c.get("member");
  if (!roles.includes("helper") && !roles.includes("chair")) {
    throw new HttpError(403, "forbidden", "Only check-in helpers and chairs can do that.");
  }
  await next();
});

// For actions that would do lasting harm from an unlocked laptop.
export const requireFreshSignIn = createMiddleware<MemberEnv>(async (c, next) => {
  if (Date.now() - c.get("member").signedInAt > FRESH_MS) {
    throw new HttpError(403, "sign_in_again", "Sign in again to do that.");
  }
  await next();
});
