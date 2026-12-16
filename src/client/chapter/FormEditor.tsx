import { useEffect, useState } from "react";
import type { FormInfo } from "../../shared/api";
import {
  type Audience,
  MAX_HELP,
  MAX_LABEL,
  MAX_QUESTIONS,
  type Question,
  type QuestionType,
} from "../../shared/registration";
import { messageOf } from "./api";
import { useChapter } from "./ChairRoutes";
import { ErrorText, Field } from "./Field";

const blank = (): Question => ({
  id: crypto.randomUUID(),
  label: "",
  help: "",
  type: "short",
  options: [],
  required: false,
  audience: "members",
});

// Edits the questions after the built-in ones. Nothing changes for PNMs until it's saved.
export function FormEditor({
  form,
  onSave,
  onUnsaved,
}: {
  form: FormInfo;
  onSave: (body: { baseVersion: number; questions: Question[] }) => Promise<FormInfo>;
  onUnsaved: (unsaved: boolean) => void;
}) {
  // The version being edited. A refetch must not replace what the chair has typed.
  const [base, setBase] = useState(form);
  const [questions, setQuestions] = useState(form.questions);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const unsaved = JSON.stringify(questions) !== JSON.stringify(base.questions);

  useEffect(() => {
    onUnsaved(unsaved);
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved, onUnsaved]);

  const edit = (next: Question[]) => {
    setSaved(false);
    setQuestions(next);
  };
  const move = (index: number, by: number) => {
    const next = [...questions];
    const [question] = next.splice(index, 1);
    next.splice(index + by, 0, question!);
    edit(next);
  };

  const save = async () => {
    setError(null);
    setBusy(true);
    try {
      const cleaned = questions.map((question) => ({
        ...question,
        options: question.options.map((option) => option.trim()).filter(Boolean),
      }));
      const next = await onSave({ baseVersion: base.version, questions: cleaned });
      setBase(next);
      setQuestions(next.questions);
      setSaved(true);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <p className="text-chalk">
        Every form starts with full name, name they go by, email and photo. The first question's answer shows beside
        each person in the list.
      </p>
      <ol className="mt-5 space-y-4">
        {questions.map((question, index) => (
          <li key={question.id} className="panel p-5">
            <QuestionEditor
              question={question}
              number={index + 1}
              last={index === questions.length - 1}
              onChange={(next) => edit(questions.map((item) => (item.id === next.id ? next : item)))}
              onMove={(by) => move(index, by)}
              onRemove={() => edit(questions.filter(({ id }) => id !== question.id))}
            />
          </li>
        ))}
      </ol>
      {questions.length < MAX_QUESTIONS && (
        <button type="button" className="btn btn-secondary mt-4" onClick={() => edit([...questions, blank()])}>
          Add question
        </button>
      )}

      <div className="glass sticky bottom-0 mt-6 flex flex-wrap items-center justify-between gap-3 rounded-t-2xl px-5 py-4">
        <div className="min-w-0 flex-1">
          {error ? (
            <ErrorText>{error}</ErrorText>
          ) : (
            <p role="status" className="text-chalk">
              {unsaved ? "Not saved yet" : saved ? "Saved" : "No changes"}
            </p>
          )}
        </div>
        <button type="button" className="btn btn-primary" disabled={!unsaved || busy} onClick={() => void save()}>
          Save form
        </button>
      </div>
    </div>
  );
}

function QuestionEditor({
  question,
  number,
  last,
  onChange,
  onMove,
  onRemove,
}: {
  question: Question;
  number: number;
  last: boolean;
  onChange: (question: Question) => void;
  onMove: (by: number) => void;
  onRemove: () => void;
}) {
  const { memberWord } = useChapter();
  const { id, label, help, type, options, required, audience } = question;
  const set = (patch: Partial<Question>) => onChange({ ...question, ...patch });

  return (
    <div className="space-y-4">
      <Field name={`${id}-label`} label={`Question ${number}`}>
        {(props) => (
          <input
            {...props}
            className="field"
            value={label}
            onChange={(event) => set({ label: event.target.value })}
            maxLength={MAX_LABEL}
          />
        )}
      </Field>
      <Field name={`${id}-help`} label="Help text" optional>
        {(props) => (
          <input
            {...props}
            className="field"
            value={help}
            onChange={(event) => set({ help: event.target.value })}
            maxLength={MAX_HELP}
          />
        )}
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field name={`${id}-type`} label="Answer">
          {(props) => (
            <select
              {...props}
              className="field"
              value={type}
              onChange={(event) => set({ type: event.target.value as QuestionType })}
            >
              <option value="short">Short text</option>
              <option value="long">Long text</option>
              <option value="choice">Choose one</option>
            </select>
          )}
        </Field>
        <Field name={`${id}-audience`} label="Who sees it">
          {(props) => (
            <select
              {...props}
              className="field"
              value={audience}
              onChange={(event) => set({ audience: event.target.value as Audience })}
            >
              <option value="members">Every {memberWord}</option>
              <option value="chairs">Only chairs</option>
            </select>
          )}
        </Field>
      </div>
      {type === "choice" && (
        <Field name={`${id}-options`} label="Options" help="One on each line.">
          {(props) => (
            <textarea
              {...props}
              className="field min-h-28"
              value={options.join("\n")}
              onChange={(event) => set({ options: event.target.value.split("\n") })}
            />
          )}
        </Field>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex min-h-11 items-center gap-2.5">
          <input
            type="checkbox"
            className="size-5 accent-brass"
            checked={required}
            onChange={(event) => set({ required: event.target.checked })}
          />
          Required
        </label>
        <div className="flex gap-4">
          <button type="button" className="link disabled:opacity-40" disabled={number === 1} onClick={() => onMove(-1)}>
            Move up
          </button>
          <button type="button" className="link disabled:opacity-40" disabled={last} onClick={() => onMove(1)}>
            Move down
          </button>
          <button type="button" className="link text-alert" onClick={onRemove}>
            Remove
          </button>
        </div>
      </div>
    </div>
  );
}
