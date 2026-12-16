// When people can check in to an event, used by the Worker to enforce it and by the client to explain it.

export const CHECK_IN_MARGIN_MS = 30 * 60_000;
export const CORRECTION_MS = 24 * 60 * 60_000;

export type CheckInState = "early" | "open" | "over";

interface Times {
  startsAt: number;
  endsAt: number;
}

// Opens before the start, and stays open after the end for events that run late.
export function checkInState({ startsAt, endsAt }: Times, now: number): CheckInState {
  if (now < startsAt - CHECK_IN_MARGIN_MS) return "early";
  return now <= endsAt + CHECK_IN_MARGIN_MS ? "open" : "over";
}

// Helpers get a day after the event to fix mistakes. Chairs can at any time.
export function helperMayCorrect({ startsAt, endsAt }: Times, now: number): boolean {
  return now >= startsAt - CHECK_IN_MARGIN_MS && now <= endsAt + CORRECTION_MS;
}
