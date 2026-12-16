import { env } from "cloudflare:workers";
import type { Member } from "./auth/guards";

export type AuditAction =
  | "cycle.create"
  | "cycle.update"
  | "form.update"
  | "event.create"
  | "event.update"
  | "event.delete"
  | "attendance.undo"
  | "attendance.let_in"
  | "room.create"
  | "pnm.import"
  | "pnm.export"
  | "pnm.erase";

// Records who did what to which row. Only ids are stored, never names, emails or answers.
export function auditEntry(
  { chapter, membershipId }: Member,
  action: AuditAction,
  targetId: string,
): D1PreparedStatement {
  return env.DB.prepare(
    "INSERT INTO audit_log (id, chapter_id, actor_membership_id, action, target_id, at) VALUES (?, ?, ?, ?, ?, ?)",
  ).bind(crypto.randomUUID(), chapter.id, membershipId, action, targetId, Date.now());
}
