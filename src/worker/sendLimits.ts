import { env } from "cloudflare:workers";
import { hmac } from "./crypto";

// One network may use only half of an email's day, so a stranger can't lock someone out alone.
const SENDS_PER_EMAIL = 10;
const SENDS_PER_NETWORK = 5;
const RESEND_WAIT_MS = 60_000;
// In a day. A large chapter expects 500 PNMs in a whole cycle.
const SIGN_UPS_PER_EVENT = 500;
const SIGN_UPS_PER_NETWORK = 300;

export type SendCheck = "ok" | "too_soon" | "too_many" | "chapter_cap";

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

// Counts one send against a limit, in a single statement so parallel requests can't slip past it.
async function take(scope: string, limit: number, waitMs: number): Promise<boolean> {
  const now = Date.now();
  const row = await env.DB.prepare(
    `INSERT INTO send_count (scope, day, sent, last_sent_at) VALUES (?1, ?2, 1, ?3)
     ON CONFLICT (scope, day) DO UPDATE SET sent = sent + 1, last_sent_at = ?3
     WHERE sent < ?4 AND last_sent_at <= ?3 - ?5
     RETURNING sent`,
  )
    .bind(scope, today(), now, limit, waitMs)
    .first();
  return row !== null;
}

export interface Send {
  address: string;
  // The IP address asking.
  network?: string;
  // Set when the send counts against the chapter's daily allowance.
  chapterId?: string;
  // Counts the attempt even when the chapter's allowance is used up, for requests that are kept without an email.
  keepWhenCapped?: boolean;
}

interface Limit {
  scope: string;
  limit: number;
  waitMs: number;
}

// One IPv6 customer holds at least a /64, so its addresses count together or the limit means nothing.
function networkOf(ip: string): string {
  if (!ip.includes(":")) return ip;
  const [head = "", tail] = ip.split("::");
  const groups = head.split(":");
  // Only a shortened address has "::". Its missing groups are zeros.
  if (tail !== undefined) {
    const after = tail === "" ? [] : tail.split(":");
    while (groups.length + after.length < 8) groups.push("0");
    groups.push(...after);
  }
  return groups
    .slice(0, 4)
    .map((group) => parseInt(group || "0", 16).toString(16))
    .join(":");
}

// Addresses are stored as an HMAC, because this table outlives the registration it counted.
async function limitsFor({ address, network, chapterId }: Send) {
  const hash = (value: string) => hmac(env.CODE_SECRET, value);
  const limits: Limit[] = [];
  if (network) {
    const scope = `network:${await hash(`${networkOf(network)} ${address}`)}`;
    limits.push({ scope, limit: SENDS_PER_NETWORK, waitMs: RESEND_WAIT_MS });
  }
  limits.push({ scope: `email:${await hash(address)}`, limit: SENDS_PER_EMAIL, waitMs: RESEND_WAIT_MS });
  const chapter: Limit | null = chapterId
    ? { scope: `chapter:${chapterId}`, limit: Number(env.EMAIL_DAILY_CAP), waitMs: 0 }
    : null;
  return { limits, chapter };
}

async function giveBack(limits: Pick<Limit, "scope">[]) {
  if (limits.length === 0) return;
  await env.DB.batch(
    limits.map(({ scope }) =>
      env.DB.prepare(
        "UPDATE send_count SET sent = sent - 1, last_sent_at = 0 WHERE scope = ? AND day = ? AND sent > 0",
      ).bind(scope, today()),
    ),
  );
}

// Reserves one email, or nothing at all when any limit refuses.
export async function reserveSend(send: Send): Promise<SendCheck> {
  const { limits, chapter } = await limitsFor(send);
  const taken: Limit[] = [];

  for (const limit of limits) {
    if (!(await take(limit.scope, limit.limit, limit.waitMs))) {
      await giveBack(taken);
      const row = await env.DB.prepare("SELECT sent FROM send_count WHERE scope = ? AND day = ?")
        .bind(limit.scope, today())
        .first<{ sent: number }>();
      return (row?.sent ?? 0) >= limit.limit ? "too_many" : "too_soon";
    }
    taken.push(limit);
  }
  if (chapter && !(await take(chapter.scope, chapter.limit, chapter.waitMs))) {
    if (!send.keepWhenCapped) await giveBack(taken);
    return "chapter_cap";
  }
  return "ok";
}

// Counts an email against the chapter's day on its own, for one whose recipient is only looked up after the others.
export const reserveChapterSend = (chapterId: string) => take(`chapter:${chapterId}`, Number(env.EMAIL_DAILY_CAP), 0);

export const releaseChapterSend = (chapterId: string) => giveBack([{ scope: `chapter:${chapterId}` }]);

// Counts one sign-up at an event. These are kept without an email, so the email limits don't bound how many are
// stored. One network can't use up the event, but may hold a crowd, since everyone there can share its wifi.
export async function reserveEventPlace(eventId: string, network: string | undefined): Promise<boolean> {
  if (network) {
    const hash = await hmac(env.CODE_SECRET, `${networkOf(network)} ${eventId}`);
    if (!(await take(`event:${eventId}:${hash}`, SIGN_UPS_PER_NETWORK, 0))) return false;
  }
  return take(`event:${eventId}`, SIGN_UPS_PER_EVENT, 0);
}

// For an email that couldn't be sent. Only call it once its code no longer works, or guesses become unlimited.
export async function releaseSend(send: Send) {
  const { limits, chapter } = await limitsFor(send);
  await giveBack(chapter ? [...limits, chapter] : limits);
}

export async function chapterSendsToday(chapterId: string): Promise<number> {
  const row = await env.DB.prepare("SELECT sent FROM send_count WHERE scope = ? AND day = ?")
    .bind(`chapter:${chapterId}`, today())
    .first<{ sent: number }>();
  return row?.sent ?? 0;
}
