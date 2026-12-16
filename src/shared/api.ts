// Responses of the chapter and registration API, shared by the Worker and the client.
import type { CheckInState } from "./events";
import type { Answers, Audience, CycleState, Question } from "./registration";

export type ChapterRole = "admin" | "chair" | "helper";

export interface ApiError {
  error: string;
  code: string;
  // Messages for single form fields, by question id or built-in field name.
  problems?: Record<string, string>;
}

export interface Me {
  email: string;
  chapters: { slug: string; name: string; roles: ChapterRole[] }[];
}

export interface ChapterInfo {
  slug: string;
  name: string;
  memberWord: string;
  timeZone: string;
  roles: ChapterRole[];
}

export interface CycleInfo {
  id: string;
  name: string;
  applyUrl: string;
  opensAt: number;
  deadlineAt: number;
  state: CycleState;
  registered: number;
}

export interface FormInfo {
  version: number;
  questions: Question[];
}

export interface CycleDetail {
  cycle: CycleInfo;
  form: FormInfo;
  emails: { sent: number; cap: number };
}

export interface EventInfo {
  id: string;
  cycleId: string;
  title: string;
  description: string;
  place: string;
  startsAt: number;
  endsAt: number;
  // How many people have checked in.
  here: number;
}

export interface ChairEvent extends EventInfo {
  // What the printed code holds.
  checkInUrl: string;
}

export interface PnmRow {
  id: string;
  name: string;
  preferredName: string | null;
  photoUrl: string | null;
  // The answer to the form's first question, such as a major.
  summary: string;
  status: PnmStatus;
  // How many events they came to.
  events: number;
  imported: boolean;
  // Imported, or let in by a helper, and their email isn't confirmed yet.
  unconfirmed: boolean;
  createdAt: number;
}

export type PnmStatus = "registered" | "withdrawn";

export interface PnmDetail extends PnmRow {
  email: string;
  answers: { label: string; answer: string; audience: Audience }[];
  attended: { title: string; at: number }[];
}

// A voting room started from a cycle.
export interface RoomCopy {
  code: string;
  createdAt: number;
}

export interface RoomStarted {
  code: string;
  hostKey: string;
  // Those whose photos still have to be copied.
  pnmIds: string[];
}

export interface ImportSummary {
  added: number;
  existing: number;
  // One per email. The id is null for someone a preview hasn't saved.
  people: { email: string; pnmId: string | null; needsPhoto: boolean }[];
}

export interface PublicForm {
  chapter: { name: string; contactName: string; contactEmail: string; timeZone: string; memberWord: string };
  cycle: { id: string; name: string; opensAt: number; deadlineAt: number; state: CycleState };
  form: FormInfo;
  turnstileSiteKey: string;
}

// What scanning an event's printed code shows, to anyone.
export interface PublicEvent extends Pick<PublicForm, "chapter" | "cycle" | "turnstileSiteKey"> {
  event: Omit<EventInfo, "here">;
  checkIn: CheckInState;
  // Set while the cycle itself is open.
  applyUrl: string | null;
  // Set while check-in is open, when new people may register here whatever the cycle's dates say.
  form: FormInfo | null;
}

export interface RosterPerson {
  id: string;
  name: string;
  preferredName: string | null;
  photoUrl: string | null;
  status: PnmStatus;
}

// What helpers see. It never holds emails or answers.
export interface Roster {
  event: EventInfo;
  people: RosterPerson[];
}

export interface Attendance {
  // Newest first.
  here: { pnmId: string; at: number }[];
  // People who signed up at this event and haven't confirmed their email.
  waiting: { id: string; name: string }[];
}

export interface CodeSent {
  codeId: string;
}

// The answer to signing up at an event. The sign-up is kept even when its email can't go out, because a helper can
// let the person in. Anywhere else, a failed email is an error.
export interface EventSignUp {
  // Null when the day's emails are used up, so no code exists.
  codeId: string | null;
  emailed: boolean;
}

export interface Verified {
  cycleId: string;
  // True when this email had already registered, so the earlier registration was kept.
  existing: boolean;
}

export interface MyRegistration extends Omit<PublicForm, "turnstileSiteKey"> {
  // The questions as they were when this person answered. `form` has the newest ones, for editing.
  answered: Question[];
  pnm: {
    name: string;
    preferredName: string | null;
    email: string;
    photoUrl: string | null;
    answers: Answers;
    status: PnmStatus;
  };
  events: (Omit<EventInfo, "here" | "cycleId"> & { checkedInAt: number | null })[];
}
