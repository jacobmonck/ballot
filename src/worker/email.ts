import { env } from "cloudflare:workers";

export interface Email {
  to: string;
  subject: string;
  text: string;
}

// "Ballot <a@b.c>" split into the parts Mailpit wants.
function parseAddress(value: string): { Name: string; Email: string } {
  const match = /^(.*?)\s*<(.+)>$/.exec(value);
  return match ? { Name: match[1]!, Email: match[2]! } : { Name: "", Email: value };
}

async function deliver(url: string, headers: Record<string, string>, body: unknown) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  // The provider's reply can repeat the address, so only the status is reported.
  if (!response.ok) throw new Error(`Email provider answered ${response.status}`);
}

// Sends through Mailpit when its address is set, which is only ever true locally, and Resend otherwise.
export async function sendEmail({ to, subject, text }: Email): Promise<void> {
  const allowed = env.EMAIL_ALLOWLIST ? env.EMAIL_ALLOWLIST.toLowerCase().split(",") : null;
  if (allowed && !allowed.some((address) => address.trim() === to)) return;

  if (env.MAILPIT_URL) {
    const message = { From: parseAddress(env.EMAIL_FROM), To: [{ Email: to }], Subject: subject, Text: text };
    return deliver(`${env.MAILPIT_URL}/api/v1/send`, {}, message);
  }
  if (!env.RESEND_API_KEY) throw new Error("No email provider is set up");
  return deliver(
    "https://api.resend.com/emails",
    { Authorization: `Bearer ${env.RESEND_API_KEY}` },
    { from: env.EMAIL_FROM, to: [to], subject, text },
  );
}

const IGNORE = "It works for 10 minutes. If you didn't ask for it, you can ignore this email.";

export function signInEmail(code: string) {
  return { subject: `${code} is your Ballot sign-in code`, text: `Your sign-in code is ${code}.\n\n${IGNORE}` };
}

export function registrationEmail(chapter: string, code: string) {
  return {
    subject: `${code} is your ${chapter} code`,
    text: `Your code to register with ${chapter} is ${code}.\n\n${IGNORE}`,
  };
}
