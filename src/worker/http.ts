import { cleanEmail } from "../shared/registration";
import type { Context } from "hono";
import { z } from "zod";
import type { ApiError } from "../shared/api";

type Status = 400 | 401 | 403 | 404 | 409 | 411 | 413 | 429 | 502 | 503;

// An expected failure, sent to the client as is.
export class HttpError extends Error {
  constructor(
    readonly status: Status,
    readonly code: string,
    message: string,
    readonly problems?: Record<string, string>,
  ) {
    super(message);
  }

  body(): ApiError {
    return { error: this.message, code: this.code, ...(this.problems && { problems: this.problems }) };
  }
}

// The same answer for something missing and something in another chapter.
export const notFound = () => new HttpError(404, "not_found", "Not found.");

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  throw new HttpError(400, "bad_request", issue?.message ?? "That request wasn't understood.");
}

export async function readJson<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  const body: unknown = await c.req.json().catch(() => null);
  return parse(schema, body);
}

// Reads a form upload: one JSON field called data, and an optional photo.
export async function readUpload<T extends z.ZodType>(c: Context, schema: T, maxBytes: number) {
  const length = Number(c.req.header("Content-Length"));
  if (!length) throw new HttpError(411, "bad_request", "That upload has no size.");
  if (length > maxBytes) throw new HttpError(413, "photo_too_large", "That photo is too large.");

  const form = await c.req.formData().catch(() => null);
  const raw = form?.get("data");
  let data: unknown = null;
  try {
    data = typeof raw === "string" ? JSON.parse(raw) : null;
  } catch {
    // Reported by the schema below.
  }
  const photo = form?.get("photo") as File | string | null | undefined;
  return { data: parse(schema, data), photo: photo && typeof photo !== "string" ? photo : null };
}

export const emailInput = z.string().max(254).transform(cleanEmail).pipe(z.email("Enter a full email address."));
