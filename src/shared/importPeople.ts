// Turns a form export into people to import, used by the import page. The Worker checks everything again.
import { z } from "zod";
import { guessColumn, normalizePhotoUrl } from "./csv";
import { type Answers, cleanEmail, MAX_LONG_ANSWER, MAX_PERSON_NAME, type Question } from "./registration";

export const MAX_IMPORT_ROWS = 500;

// What one column holds. Answers go to a question on the cycle's form, so its audience applies to them too.
export type ImportColumn = "name" | "email" | "photo" | "ignore" | `question:${string}`;

export interface ImportPerson {
  email: string;
  name: string;
  photoUrl: string | null;
  answers: Answers;
}

export interface ImportResult {
  people: ImportPerson[];
  // Rows replaced by a later one with the same email.
  repeated: number;
  // Rows as a spreadsheet numbers them, with the headers as row 1.
  unusable: { row: number; reason: string }[];
}

const simplify = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

export function guessImportColumn(header: string, questions: Question[]): ImportColumn {
  const question = questions.find(({ label }) => simplify(label) === simplify(header));
  if (question) return `question:${question.id}`;
  if (/e-?mail/i.test(header)) return "email";
  const guess = guessColumn(header);
  return guess === "question" ? "ignore" : guess;
}

function problemWith({ email, name, answers }: ImportPerson): string | null {
  if (!name) return "No name";
  if (!email) return "No email";
  if (!z.email().safeParse(email).success) return "That email isn't valid";
  if (name.length > MAX_PERSON_NAME) return "The name is too long";
  if (Object.values(answers).some((answer) => answer.length > MAX_LONG_ANSWER)) return "An answer is too long";
  return null;
}

// One person per email. People resubmit forms to fix mistakes, so the last row wins.
export function buildPeople(rows: string[][], columns: ImportColumn[]): ImportResult {
  const people = new Map<string, ImportPerson>();
  const unusable: ImportResult["unusable"] = [];
  let repeated = 0;

  rows.slice(1).forEach((row, index) => {
    const names: string[] = [];
    const person: ImportPerson = { email: "", name: "", photoUrl: null, answers: {} };
    columns.forEach((column, position) => {
      const value = (row[position] ?? "").trim();
      if (!value) return;
      if (column === "name") names.push(value);
      else if (column === "email") person.email ||= cleanEmail(value);
      else if (column === "photo") person.photoUrl ??= normalizePhotoUrl(value);
      else if (column !== "ignore") person.answers[column.slice("question:".length)] = value;
    });
    person.name = names.join(" ");

    const reason = problemWith(person);
    if (reason) {
      unusable.push({ row: index + 2, reason });
      return;
    }
    if (people.has(person.email)) repeated++;
    people.set(person.email, person);
  });

  return { people: [...people.values()], repeated, unusable };
}
