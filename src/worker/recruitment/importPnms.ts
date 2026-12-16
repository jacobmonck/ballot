import { env } from "cloudflare:workers";
import type { Hono } from "hono";
import { z } from "zod";
import type { ImportSummary } from "../../shared/api";
import { isDrivePhoto } from "../../shared/csv";
import { MAX_IMPORT_ROWS } from "../../shared/importPeople";
import { MAX_LONG_ANSWER, MAX_PERSON_NAME } from "../../shared/registration";
import { auditEntry } from "../audit";
import type { MemberEnv } from "../auth/guards";
import { emailInput, HttpError, notFound, parse, readJson } from "../http";
import { downloadPhoto, type PhotoImportResult } from "../photos";
import { findCycle, latestForm } from "./cycles";
import { erasePhoto, readPhoto, storePhoto } from "./photos";

// D1 takes values up to 2 MB, and everyone is sent to it as one.
const MAX_IMPORT_CHARS = 1_500_000;

const importBody = z.object({
  preview: z.boolean(),
  people: z
    .array(
      z.object({
        email: emailInput,
        name: z.string().trim().min(1, "Everyone needs a name.").max(MAX_PERSON_NAME),
        answers: z.record(z.string(), z.string().max(MAX_LONG_ANSWER)),
      }),
    )
    .min(1, "There's nobody to import.")
    .max(MAX_IMPORT_ROWS, `Import up to ${MAX_IMPORT_ROWS} people at a time.`),
});

interface Known {
  email: string;
  id: string;
  photo_id: string | null;
}

async function registered(cycleId: string, emails: string[]): Promise<Map<string, Known>> {
  const { results } = await env.DB.prepare(
    `SELECT person.email, pnm.id, pnm.photo_id FROM pnm JOIN person ON person.id = pnm.person_id
     WHERE pnm.cycle_id = ? AND person.email IN (SELECT value FROM json_each(?))`,
  )
    .bind(cycleId, JSON.stringify(emails))
    .all<Known>();
  return new Map(results.map((row) => [row.email, row]));
}

// Adds the import routes to the PNM routes, which are for chairs only.
export function addImportRoutes(pnms: Hono<MemberEnv>) {
  // Adds people collected in another form. Anyone already registered is left as they are, and nobody is emailed.
  pnms.post("/import", async (c) => {
    const member = c.get("member");
    const cycle = await findCycle(member, c.req.param("cycle")!);
    const text = await c.req.text();
    if (text.length > MAX_IMPORT_CHARS) {
      throw new HttpError(413, "too_large", "That's too much text for one import. Split the file.");
    }
    let raw: unknown = null;
    try {
      raw = JSON.parse(text);
    } catch {
      // Reported by the schema below.
    }
    const { preview, people } = parse(importBody, raw);

    const form = await latestForm(cycle.id);
    const questions = new Set(form.questions.map(({ id }) => id));
    if (people.some(({ answers }) => Object.keys(answers).some((id) => !questions.has(id)))) {
      throw new HttpError(400, "bad_request", "The form has changed. Reload the page and match the columns again.");
    }

    const emails = [...new Set(people.map(({ email }) => email))];
    const before = await registered(cycle.id, emails);
    const fresh = people.filter(({ email }) => !before.has(email));
    const summarize = (known: Map<string, Known>, added: number): ImportSummary => ({
      added,
      existing: emails.length - added,
      people: emails.map((email) => {
        const row = known.get(email);
        return { email, pnmId: row?.id ?? null, needsPhoto: !row?.photo_id };
      }),
    });
    if (preview || fresh.length === 0) return c.json(summarize(before, preview ? fresh.length : 0));

    // Sent as one value, so any number of people takes three statements, saved together or not at all.
    const rows = JSON.stringify(
      fresh.map((person) => ({ ...person, personId: crypto.randomUUID(), pnmId: crypto.randomUUID() })),
    );
    const now = Date.now();
    const [, added] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO person (id, chapter_id, email, created_at)
         SELECT value ->> 'personId', ?2, value ->> 'email', ?3 FROM json_each(?1) WHERE true
         ON CONFLICT DO NOTHING`,
      ).bind(rows, member.chapter.id, now),
      env.DB.prepare(
        `INSERT INTO pnm (id, chapter_id, cycle_id, person_id, name, form_version, answers, source, unconfirmed,
                          created_at, updated_at)
         SELECT value ->> 'pnmId', ?2, ?3, person.id, value ->> 'name', ?4, value -> 'answers', 'import', 1, ?5, ?5
         FROM json_each(?1) JOIN person ON person.chapter_id = ?2 AND person.email = value ->> 'email' WHERE true
         ON CONFLICT (cycle_id, person_id) DO NOTHING RETURNING id`,
      ).bind(rows, member.chapter.id, cycle.id, form.version, now),
      auditEntry(member, "pnm.import", `${cycle.id}:${fresh.length}`),
    ]);
    return c.json(summarize(await registered(cycle.id, emails), added!.results.length));
  });

  // Copies one imported person's Drive photo. Only Drive is fetched, so this can't be pointed at any other address.
  pnms.post("/:pnm/photo", async (c) => {
    const member = c.get("member");
    const find = () =>
      env.DB.prepare("SELECT id, photo_id FROM pnm WHERE chapter_id = ? AND cycle_id = ? AND id = ?")
        .bind(member.chapter.id, c.req.param("cycle"), c.req.param("pnm"))
        .first<{ id: string; photo_id: string | null }>();
    const pnm = await find();
    if (!pnm) throw notFound();
    const { url } = await readJson(c, z.object({ url: z.string().max(2_048) }));
    if (!isDrivePhoto(url)) throw new HttpError(400, "bad_request", "Only Google Drive photos can be copied.");

    const answer = (result: { status: PhotoImportResult["status"] }) =>
      c.json({ status: result.status }, result.status === "saved" ? 200 : 422);
    if (pnm.photo_id) return answer({ status: "saved" });

    const downloaded = await downloadPhoto(url);
    if ("status" in downloaded) return answer(downloaded);
    const photo = await readPhoto(new File([downloaded.bytes], "photo")).catch(() => null);
    if (!photo) return answer({ status: "not_shared" });

    const photoId = await storePhoto(member.chapter.id, photo);
    const { meta } = await env.DB.prepare("UPDATE pnm SET photo_id = ? WHERE id = ? AND photo_id IS NULL")
      .bind(photoId, pnm.id)
      .run();
    // They were erased, or added a photo themselves, while this one was downloading.
    if (meta.changes === 0) {
      await erasePhoto(photoId);
      if (!(await find())) throw notFound();
    }
    return answer({ status: "saved" });
  });
}
