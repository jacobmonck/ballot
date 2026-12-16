import { useEffect, useState } from "react";
import { MAX_LONG_ANSWER, MAX_PERSON_NAME, MAX_SHORT_ANSWER, type Question } from "../../shared/registration";
import { Field } from "./Field";
import { preparePhoto } from "./photo";

export interface PersonDraft {
  name: string;
  preferredName: string;
  email: string;
  answers: Record<string, string>;
}

export const emptyDraft: PersonDraft = { name: "", preferredName: "", email: "", answers: {} };

// Moves to the first field with a problem, so it isn't missed above the fold.
export function focusProblem(problems: Record<string, string>, questions: Question[]) {
  const order = ["name", "preferredName", "email", "photo", ...questions.map(({ id }) => id)];
  const first = order.find((name) => problems[name]);
  if (first) requestAnimationFrame(() => document.getElementById(`field-${first}`)?.focus());
}

// Name, email, photo and the chapter's questions, for registering and for editing later.
export function PersonFields({
  draft,
  onChange,
  questions,
  problems,
  memberWord,
  showEmail,
  currentPhoto,
  photo,
  onPhoto,
}: {
  draft: PersonDraft;
  onChange: (draft: PersonDraft) => void;
  questions: Question[];
  problems: Record<string, string>;
  memberWord: string;
  showEmail: boolean;
  currentPhoto: string | null;
  photo: Blob | null;
  onPhoto: (photo: Blob) => void;
}) {
  const set = (patch: Partial<PersonDraft>) => onChange({ ...draft, ...patch });

  return (
    <div className="space-y-7">
      <Field name="name" label="Full name" problem={problems.name}>
        {(props) => (
          <input
            {...props}
            className="field"
            value={draft.name}
            onChange={(event) => set({ name: event.target.value })}
            maxLength={MAX_PERSON_NAME}
            autoComplete="name"
            required
          />
        )}
      </Field>
      <Field name="preferredName" label="Name you go by" optional problem={problems.preferredName}>
        {(props) => (
          <input
            {...props}
            className="field"
            value={draft.preferredName}
            onChange={(event) => set({ preferredName: event.target.value })}
            maxLength={MAX_PERSON_NAME}
            autoComplete="nickname"
          />
        )}
      </Field>
      {showEmail && (
        <Field name="email" label="Email" help="We'll send a code here to confirm it's you." problem={problems.email}>
          {(props) => (
            <input
              {...props}
              type="email"
              className="field"
              value={draft.email}
              onChange={(event) => set({ email: event.target.value })}
              maxLength={254}
              autoComplete="email"
              required
            />
          )}
        </Field>
      )}

      <PhotoField currentPhoto={currentPhoto} photo={photo} problem={problems.photo} onPhoto={onPhoto} />

      {questions.map((question) => (
        <QuestionField
          key={question.id}
          question={question}
          value={draft.answers[question.id] ?? ""}
          problem={problems[question.id]}
          memberWord={memberWord}
          onChange={(value) => set({ answers: { ...draft.answers, [question.id]: value } })}
        />
      ))}
    </div>
  );
}

function PhotoField({
  currentPhoto,
  photo,
  problem,
  onPhoto,
}: {
  currentPhoto: string | null;
  photo: Blob | null;
  problem?: string;
  onPhoto: (photo: Blob) => void;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  const [unreadable, setUnreadable] = useState(false);

  useEffect(() => {
    if (!photo) return;
    const url = URL.createObjectURL(photo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setUnreadable(false);
    try {
      onPhoto(await preparePhoto(file));
    } catch {
      setUnreadable(true);
    }
  };

  const shown = (photo && preview) || currentPhoto;
  return (
    <Field
      name="photo"
      label="Photo"
      help="A clear photo of just you, so people can recognize you."
      problem={unreadable ? "We couldn't read that photo. Choose a JPEG or PNG." : photo ? undefined : problem}
    >
      {(props) => (
        <div className="flex items-center gap-4">
          {shown && <img src={shown} alt="Your choice" className="size-20 rounded-2xl object-cover" />}
          {/* The input covers the button, so it keeps its own keyboard and screen reader behaviour. */}
          <span className="btn btn-secondary relative has-focus-visible:outline-2 has-focus-visible:outline-brass">
            {shown ? "Change photo" : "Add photo"}
            <input
              {...props}
              type="file"
              accept="image/*"
              className="absolute inset-0 cursor-pointer opacity-0"
              onChange={(event) => void choose(event.target.files?.[0])}
            />
          </span>
        </div>
      )}
    </Field>
  );
}

function QuestionField({
  question,
  value,
  problem,
  memberWord,
  onChange,
}: {
  question: Question;
  value: string;
  problem?: string;
  memberWord: string;
  onChange: (value: string) => void;
}) {
  const { id, label, help, type, options, required, audience } = question;
  const seenBy = audience === "chairs" ? `Only recruitment chairs see this, not every ${memberWord}.` : "";

  return (
    <Field
      name={id}
      label={label}
      help={[help, seenBy].filter(Boolean).join(" ")}
      optional={!required}
      problem={problem}
    >
      {(props) => {
        if (type === "long") {
          return (
            <textarea
              {...props}
              className="field min-h-32 resize-y"
              value={value}
              onChange={(event) => onChange(event.target.value)}
              maxLength={MAX_LONG_ANSWER}
              required={required}
            />
          );
        }
        if (type === "choice") {
          return (
            <select
              {...props}
              className="field"
              value={value}
              onChange={(event) => onChange(event.target.value)}
              required={required}
            >
              <option value="">Choose one</option>
              {options.map((option) => (
                <option key={option}>{option}</option>
              ))}
            </select>
          );
        }
        return (
          <input
            {...props}
            className="field"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            maxLength={MAX_SHORT_ANSWER}
            required={required}
          />
        );
      }}
    </Field>
  );
}
