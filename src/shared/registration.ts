// The registration form's shape and rules, used by the Worker to enforce them and by the client to explain them.

export type QuestionType = "short" | "long" | "choice";
// Who may read an answer: every member of the chapter, or only its chairs.
export type Audience = "members" | "chairs";

export interface Question {
  id: string;
  label: string;
  help: string;
  type: QuestionType;
  // Only used by choice questions.
  options: string[];
  required: boolean;
  audience: Audience;
}

// Answers by question id. Skipped questions are left out.
export type Answers = Record<string, string>;

export const MAX_QUESTIONS = 40;
export const MAX_LABEL = 300;
export const MAX_HELP = 500;
export const MAX_OPTIONS = 20;
export const MAX_OPTION = 100;
export const MAX_SHORT_ANSWER = 300;
export const MAX_LONG_ANSWER = 3_000;
export const MAX_PERSON_NAME = 80;
export const MAX_PHOTO_BYTES = 5_000_000;

export type CycleState = "upcoming" | "open" | "closed";

export function cycleState(
  cycle: { opensAt: number; deadlineAt: number; closedAt: number | null },
  now: number,
): CycleState {
  if (cycle.closedAt !== null || now > cycle.deadlineAt) return "closed";
  return now < cycle.opensAt ? "upcoming" : "open";
}

// Trims and lowercases. Dots and plus tags are kept, since removing them can merge two real people.
export function cleanEmail(value: string): string {
  return value.trim().toLowerCase();
}

// Checks answers against the questions. Returns the cleaned answers, or a message for each question that has a problem.
export function checkAnswers(
  questions: Question[],
  raw: Record<string, string>,
): { answers: Answers; problems: Record<string, string> } {
  const answers: Answers = {};
  const problems: Record<string, string> = {};

  for (const question of questions) {
    const value = (raw[question.id] ?? "").trim();
    const limit = question.type === "long" ? MAX_LONG_ANSWER : MAX_SHORT_ANSWER;

    if (!value) {
      if (question.required) problems[question.id] = "This one is required.";
    } else if (value.length > limit) {
      problems[question.id] = `Keep this under ${limit} characters.`;
    } else if (question.type === "choice" && !question.options.includes(value)) {
      problems[question.id] = "Choose one of the options.";
    } else {
      answers[question.id] = value;
    }
  }
  return { answers, problems };
}

// The form a new cycle starts with. Chairs can change all of it.
export function startingQuestions(chapterName: string): Question[] {
  const question = (id: string, label: string, rest: Partial<Question>): Question => ({
    id,
    label,
    help: "",
    type: "short",
    options: [],
    required: true,
    audience: "members",
    ...rest,
  });

  return [
    question("major", "Major", { help: "Write Undecided if you haven't chosen." }),
    question("graduation", "Expected graduation term and year", { help: "For example, Spring 2029." }),
    question("phone", "Phone number", { help: "For day-of changes to events.", required: false, audience: "chairs" }),
    question("goals", `What are you hoping to get out of ${chapterName}?`, { type: "long", help: "2 to 4 sentences." }),
    question("proud", "Tell us about something you've worked on or been part of that you're proud of.", {
      type: "long",
      help: "2 to 4 sentences.",
    }),
    question("talk", "What could you talk about for an hour?", {}),
    question("source", "How did you hear about us?", {
      type: "choice",
      options: ["Friend or member", "Tabling", "Instagram", "Class", "Other"],
      required: false,
      audience: "chairs",
    }),
    question("access", "Is there anything that would make our events easier for you to attend?", {
      type: "long",
      required: false,
      audience: "chairs",
    }),
  ];
}
