import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Only applies what's missing, so running it for every test file is safe.
await applyD1Migrations(
  env.DB,
  (env as unknown as { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] }).TEST_MIGRATIONS,
);
