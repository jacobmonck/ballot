import { env } from "cloudflare:workers";

// Every address the site may be used from. The first one is used in links.
export function siteOrigins(): string[] {
  return (env.SITE_ORIGINS as string).split(",").map((origin) => origin.trim());
}

// Browsers always send Origin on requests that change data, so a missing one is refused too.
export function isTrustedOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  return origin !== null && siteOrigins().includes(origin);
}
