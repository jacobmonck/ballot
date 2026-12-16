// Creates chapters and invites people to them. There are no screens for this yet.
//
//   bun run operator chapter --slug akpsi --name AKPsi --zone America/New_York --contact "Sam Lee" --contact-email sam@school.edu [--word brother]
//   bun run operator invite --slug akpsi --email sam@school.edu --name "Sam Lee" --roles admin,chair
//
// Add --staging or --production to change those databases. Without either, it uses the local one.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { isTimeZone } from "../src/shared/time.ts";

const INVITATION_DAYS = 7;
const ROLES = ["admin", "chair", "helper"];
const SITES = { local: "http://localhost:8787", production: "https://ballot.monck.dev" };

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    ...Object.fromEntries(
      ["slug", "name", "zone", "contact", "contact-email", "word", "email", "roles", "site"].map((name) => [
        name,
        { type: "string" },
      ]),
    ),
    staging: { type: "boolean" },
    production: { type: "boolean" },
  },
});

function stop(message) {
  console.error(message);
  process.exit(1);
}

function need(name) {
  const value = values[name]?.trim();
  if (!value) stop(`Missing --${name}. The top of scripts/operator.mjs shows how to use it.`);
  return value;
}

const quote = (value) => (typeof value === "number" ? String(value) : `'${value.replaceAll("'", "''")}'`);

// Runs SQL from a file, so nothing personal appears in the process list, and returns the rows it produced.
function run(sql) {
  const folder = mkdtempSync(join(tmpdir(), "ballot-"));
  const file = join(folder, "run.sql");
  const target = values.production ? ["--remote"] : values.staging ? ["--remote", "--env", "staging"] : ["--local"];
  let failure = null;
  try {
    writeFileSync(file, sql, { mode: 0o600 });
    const args = ["wrangler", "d1", "execute", "DB", ...target, "--yes", "--json", "--file", file];
    const { status, stdout, stderr } = spawnSync("bunx", args, { encoding: "utf8" });
    failure = status === 0 ? null : stdout + stderr;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  // After the cleanup, because exiting skips it.
  if (failure !== null) stop(failure);
}

const slug = need("slug");
if (!/^[a-z0-9-]{2,40}$/.test(slug)) stop("--slug may only hold lowercase letters, numbers and dashes.");
const now = Date.now();

if (positionals[0] === "chapter") {
  const zone = need("zone");
  if (!isTimeZone(zone)) stop(`${zone} isn't a time zone. Use a name such as America/New_York.`);
  const row = [
    crypto.randomUUID(),
    slug,
    need("name"),
    values.word ?? "member",
    zone,
    need("contact"),
    need("contact-email"),
    now,
  ];
  run(
    `INSERT INTO chapter (id, slug, name, member_word, time_zone, contact_name, contact_email, created_at)
     VALUES (${row.map(quote).join(", ")});`,
  );
  console.log(`Created ${need("name")}. Now invite its first chair with: bun run operator invite --slug ${slug} ...`);
} else if (positionals[0] === "invite") {
  const roles = need("roles").split(",");
  if (roles.some((role) => !ROLES.includes(role))) stop(`--roles may hold ${ROLES.join(", ")}.`);
  const email = need("email").toLowerCase();
  const site = values.site ?? (values.staging ? need("site") : values.production ? SITES.production : SITES.local);

  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const hash = Buffer.from(digest).toString("hex");
  const columns = [crypto.randomUUID(), email, need("name"), JSON.stringify(roles), hash, now];

  // A newer invitation replaces one still waiting. A wrong slug fails, because chapter_id can't be null.
  run(
    `UPDATE invitation SET status = 'cancelled' WHERE status = 'pending' AND email = ${quote(email)}
       AND chapter_id = (SELECT id FROM chapter WHERE slug = ${quote(slug)});
     INSERT INTO invitation (id, email, name, roles, token_hash, created_at, expires_at, chapter_id)
     VALUES (${columns.map(quote).join(", ")}, ${now + INVITATION_DAYS * 86_400_000},
       (SELECT id FROM chapter WHERE slug = ${quote(slug)}));`,
  );
  console.log(`Send this link to ${email}. It works once, for ${INVITATION_DAYS} days:\n\n${site}/invite#${token}`);
} else {
  stop("Choose chapter or invite. The top of scripts/operator.mjs shows how to use it.");
}
