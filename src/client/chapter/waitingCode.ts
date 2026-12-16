// As long as an emailed code works.
const LIFE_MS = 10 * 60_000;

// A code someone has been sent and hasn't entered. Kept in this tab, because phones often reload a page after a trip
// to the mail app, and the code would have nowhere to go.
export interface WaitingCode {
  email: string;
  // Null when no email could go out, and a helper has to let them in.
  codeId: string | null;
}

const keyFor = (place: string) => `code:${place}`;

export function readWaitingCode(place: string): WaitingCode | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(keyFor(place)) ?? "null") as
      (WaitingCode & { until: number }) | null;
    return saved && saved.until > Date.now() ? { email: saved.email, codeId: saved.codeId } : null;
  } catch {
    return null;
  }
}

export function writeWaitingCode(place: string, waiting: WaitingCode | null) {
  try {
    if (waiting) sessionStorage.setItem(keyFor(place), JSON.stringify({ ...waiting, until: Date.now() + LIFE_MS }));
    else sessionStorage.removeItem(keyFor(place));
  } catch {
    // Private windows may refuse storage. The code step still works until the tab reloads.
  }
}
