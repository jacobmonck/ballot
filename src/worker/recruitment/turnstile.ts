import { env } from "cloudflare:workers";
import { HttpError } from "../http";

const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

// Asks Cloudflare whether the token came from a real visitor. Without a secret nothing public is accepted.
export async function checkTurnstile(token: string, ip: string | undefined): Promise<void> {
  if (!env.TURNSTILE_SECRET) throw new HttpError(503, "not_ready", "Registration isn't set up yet.");

  let success = false;
  try {
    const response = await fetch(VERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: env.TURNSTILE_SECRET, response: token, ...(ip && { remoteip: ip }) }),
      signal: AbortSignal.timeout(10_000),
    });
    ({ success } = await response.json<{ success: boolean }>());
  } catch {
    throw new HttpError(503, "unavailable", "We couldn't check that you're human. Try again in a moment.");
  }
  if (!success) throw new HttpError(403, "bot_check", "The human check expired. Try again.");
}
