import { env } from "cloudflare:workers";
import { MAX_PHOTO_BYTES } from "../../shared/registration";
import { HttpError } from "../http";

// The type comes from the file's first bytes. The name and type a browser sends can say anything.
function photoType(bytes: Uint8Array): string | null {
  const starts = (signature: number[], at = 0) => signature.every((byte, index) => bytes[at + index] === byte);
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  return null;
}

// Checks a photo before anything is stored or sent.
export async function readPhoto(file: File): Promise<{ bytes: Uint8Array; type: string }> {
  if (file.size > MAX_PHOTO_BYTES) throw new HttpError(413, "photo_too_large", "That photo is too large.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = photoType(bytes);
  if (!type)
    throw new HttpError(400, "bad_photo", "Choose a JPEG or PNG photo.", { photo: "Choose a JPEG or PNG photo." });
  return { bytes, type };
}

// The row goes in first, so a file can never be stored without a record that leads to it.
export async function storePhoto(
  chapterId: string,
  { bytes, type }: { bytes: Uint8Array; type: string },
): Promise<string> {
  const id = crypto.randomUUID();
  const key = `chapter/${chapterId}/${id}`;
  await env.DB.prepare("INSERT INTO photo (id, chapter_id, r2_key, content_type, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, chapterId, key, type, Date.now())
    .run();
  await env.PHOTOS.put(key, bytes, { httpMetadata: { contentType: type } });
  return id;
}

export async function photoResponse(photo: { r2_key: string; content_type: string } | null): Promise<Response> {
  const object = photo && (await env.PHOTOS.get(photo.r2_key));
  if (!object) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

  return new Response(object.body, {
    headers: {
      "Content-Type": photo.content_type,
      // Personal data, so browsers keep it in memory for the open page and never on disk.
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
}

// Erases a photo nothing points to any more. If this fails, the daily job finds it.
export async function erasePhoto(id: string) {
  try {
    const photo = await env.DB.prepare("SELECT r2_key FROM photo WHERE id = ?").bind(id).first<{ r2_key: string }>();
    if (!photo) return;
    await env.PHOTOS.delete(photo.r2_key);
    await env.DB.prepare("DELETE FROM photo WHERE id = ?").bind(id).run();
  } catch (error) {
    console.error("Photo not erased yet", error instanceof Error ? error.message : "unknown");
  }
}
