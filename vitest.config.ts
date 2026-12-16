import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // Set here so tests behave the same with or without a local .dev.vars.
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          SITE_ORIGINS: "https://voting.test",
          BETTER_AUTH_SECRET: "test-secret-that-is-at-least-32-characters",
          CODE_SECRET: "test-code-secret-that-is-at-least-32-characters",
          MAILPIT_URL: "http://mailpit.test",
          EMAIL_ALLOWLIST: "",
          TURNSTILE_SITE_KEY: "test-site-key",
          TURNSTILE_SECRET: "test-turnstile-secret",
        },
      },
    }),
  ],
  test: { include: ["test/**/*.test.ts"], setupFiles: ["./test/migrations.ts"] },
}));
