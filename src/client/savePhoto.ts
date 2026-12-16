// Few enough at once that Drive doesn't start refusing them.
export const CONCURRENT_PHOTOS = 4;
const MAX_TRIES = 3;
const RETRY_MS = 2_000;

export type PhotoFailure = "not_shared" | "other";

// Asks the server to copy one Drive photo, retrying with a longer wait while Drive is busy.
// Returns null once it's saved, or why it couldn't be.
export async function savePhoto(ask: () => Promise<Response>): Promise<PhotoFailure | null> {
  for (let attempt = 1; ; attempt++) {
    let status: string | undefined;

    try {
      const response = await ask();
      if (response.ok) return null;
      ({ status } = (await response.json()) as { status?: string });
    } catch {
      status = "unavailable";
    }

    if (status === "not_shared") return "not_shared";
    if (status !== "unavailable" || attempt === MAX_TRIES) return "other";

    await new Promise((resolve) => setTimeout(resolve, RETRY_MS * attempt));
  }
}
