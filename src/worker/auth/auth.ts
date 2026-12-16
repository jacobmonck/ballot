import { env, waitUntil } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { emailOTP } from "better-auth/plugins";
import { sendEmail, signInEmail } from "../email";
import { reserveSend } from "../sendLimits";
import { siteOrigins } from "../origins";

const DAY_S = 24 * 60 * 60;

export const CODE_LIFE_S = 10 * 60;
export const CODE_ATTEMPTS = 5;

// Only people with an account or a live invitation may get a code or an account.
async function isInvited(email: string): Promise<boolean> {
  const row = await env.DB.prepare(
    "SELECT 1 FROM invitation WHERE email = ? AND status = 'pending' AND expires_at > ? LIMIT 1",
  )
    .bind(email, Date.now())
    .first();
  return row !== null;
}

async function hasAccount(email: string): Promise<boolean> {
  return (await env.DB.prepare('SELECT 1 FROM "user" WHERE email = ?').bind(email).first()) !== null;
}

// Emails a sign-in code if the address may have one. It runs after the response, so neither the answer nor its
// timing shows whether the email is known.
//
// Better Auth gives every new code five fresh guesses, so a code is only created once the limits allow an email.
// Creating one for each request would allow unlimited guessing, and would replace a code already on its way.
export function sendSignInCode(email: string, network: string | undefined) {
  const send = async () => {
    if (!(await hasAccount(email)) && !(await isInvited(email))) return;
    if ((await reserveSend({ address: `signin:${email}`, network })) !== "ok") return;
    const code = await auth().api.createVerificationOTP({ body: { email, type: "sign-in" } });
    await sendEmail({ to: email, ...signInEmail(code) });
  };
  waitUntil(
    send().catch((error: unknown) => {
      console.error("Sign-in email failed", error instanceof Error ? error.message : "unknown");
    }),
  );
}

// One instance per isolate. It only holds bindings, so sharing it between requests is safe.
function createAuth() {
  const [baseURL] = siteOrigins();

  return betterAuth({
    appName: "Ballot",
    baseURL,
    basePath: "/api/auth",
    trustedOrigins: siteOrigins(),
    secret: env.BETTER_AUTH_SECRET,
    database: env.DB,
    telemetry: { enabled: false },
    // The cookie cache stays off, so a revoked sign-in stops working on the next request.
    session: { expiresIn: 30 * DAY_S, updateAge: DAY_S },
    rateLimit: { enabled: true, storage: "database" },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => ((await isInvited(user.email.toLowerCase())) ? { data: user } : false),
        },
      },
    },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: CODE_LIFE_S,
        allowedAttempts: CODE_ATTEMPTS,
        storeOTP: "hashed",
        // Per address, so it must fit a whole chapter on one wifi network. The limits per email are stricter.
        rateLimit: { window: 60, max: 100 },
        // Required, but never used: sendSignInCode creates and sends every code.
        sendVerificationOTP: async () => {},
      }),
    ],
  });
}

let instance: ReturnType<typeof createAuth> | undefined;

export function auth() {
  return (instance ??= createAuth());
}
