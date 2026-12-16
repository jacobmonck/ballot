import { type FormEvent, useState } from "react";
import type { CycleInfo } from "../../shared/api";
import { fromZoned, toZoned } from "../../shared/time";
import { messageOf } from "./api";
import { ErrorText, Field } from "./Field";

export interface CycleInput {
  name: string;
  opensAt: number;
  deadlineAt: number;
}

// A cycle's name and dates, typed and shown in the chapter's time zone.
export function CycleFields({
  cycle,
  timeZone,
  action,
  onSave,
}: {
  cycle?: CycleInfo;
  timeZone: string;
  action: string;
  onSave: (input: CycleInput) => Promise<void>;
}) {
  const [name, setName] = useState(cycle?.name ?? "");
  const [opens, setOpens] = useState(() => toZoned(cycle?.opensAt ?? Date.now(), timeZone));
  const [deadline, setDeadline] = useState(cycle ? toZoned(cycle.deadlineAt, timeZone) : "");
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "busy" | "saved">("idle");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setStatus("busy");
    try {
      await onSave({ name, opensAt: fromZoned(opens, timeZone), deadlineAt: fromZoned(deadline, timeZone) });
      setStatus("saved");
    } catch (failure) {
      setError(messageOf(failure));
      setStatus("idle");
    }
  };

  return (
    <form className="space-y-5" onSubmit={submit} onChange={() => setStatus("idle")}>
      <Field name="cycle-name" label="Name" help="For example, Spring 2027.">
        {(props) => (
          <input
            {...props}
            className="field"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={80}
            required
          />
        )}
      </Field>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field name="opens" label="Registration opens">
          {(props) => (
            <input
              {...props}
              type="datetime-local"
              className="field scheme-dark"
              value={opens}
              onChange={(event) => setOpens(event.target.value)}
              required
            />
          )}
        </Field>
        <Field name="deadline" label="Deadline" help="To take sign-ups all through rush, set this to the last day.">
          {(props) => (
            <input
              {...props}
              type="datetime-local"
              className="field scheme-dark"
              value={deadline}
              onChange={(event) => setDeadline(event.target.value)}
              required
            />
          )}
        </Field>
      </div>
      <p className="type-caption text-chalk">Times are in {timeZone.replaceAll("_", " ")}.</p>
      <ErrorText>{error}</ErrorText>
      <button type="submit" className="btn btn-primary" disabled={status === "busy"}>
        {status === "saved" ? "Saved" : action}
      </button>
    </form>
  );
}
