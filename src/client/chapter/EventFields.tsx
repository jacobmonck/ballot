import { type FormEvent, useState } from "react";
import type { EventInfo } from "../../shared/api";
import { fromZoned, toZoned } from "../../shared/time";
import { messageOf } from "./api";
import { ErrorText, Field } from "./Field";

export type EventInput = Pick<EventInfo, "title" | "place" | "description" | "startsAt" | "endsAt">;

const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

// An event's details, with times typed in the chapter's time zone.
export function EventFields({
  event,
  timeZone,
  action,
  onSave,
  onCancel,
}: {
  event?: EventInfo;
  timeZone: string;
  action: string;
  onSave: (input: EventInput) => Promise<void>;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(event?.title ?? "");
  const [place, setPlace] = useState(event?.place ?? "");
  const [description, setDescription] = useState(event?.description ?? "");
  const [starts, setStarts] = useState(event ? toZoned(event.startsAt, timeZone) : "");
  const [ends, setEnds] = useState(event ? toZoned(event.endsAt, timeZone) : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (submitted: FormEvent) => {
    submitted.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await onSave({
        title,
        place,
        description,
        startsAt: fromZoned(starts, timeZone),
        endsAt: fromZoned(ends, timeZone),
      });
    } catch (failure) {
      setError(messageOf(failure));
      setBusy(false);
    }
  };

  return (
    <form className="space-y-5" onSubmit={submit}>
      <Field name="event-title" label="Name" help="For example, Meet the Brothers.">
        {(props) => (
          <input
            {...props}
            className="field"
            value={title}
            onChange={(change) => setTitle(change.target.value)}
            maxLength={80}
            required
          />
        )}
      </Field>
      <Field name="event-place" label="Place">
        {(props) => (
          <input
            {...props}
            className="field"
            value={place}
            onChange={(change) => setPlace(change.target.value)}
            maxLength={120}
            required
          />
        )}
      </Field>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field name="event-starts" label="Starts">
          {(props) => (
            <input
              {...props}
              type="datetime-local"
              className="field scheme-dark"
              value={starts}
              onChange={(change) => {
                setStarts(change.target.value);
                // A guess that saves picking the date twice.
                if (!ends && change.target.value) {
                  setEnds(toZoned(fromZoned(change.target.value, timeZone) + TWO_HOURS_MS, timeZone));
                }
              }}
              required
            />
          )}
        </Field>
        <Field name="event-ends" label="Ends">
          {(props) => (
            <input
              {...props}
              type="datetime-local"
              className="field scheme-dark"
              value={ends}
              onChange={(change) => setEnds(change.target.value)}
              required
            />
          )}
        </Field>
      </div>
      <Field name="event-description" label="Details for PNMs" optional>
        {(props) => (
          <textarea
            {...props}
            className="field h-24 resize-y"
            value={description}
            onChange={(change) => setDescription(change.target.value)}
            maxLength={1_000}
          />
        )}
      </Field>
      <p className="type-caption text-chalk">
        Times are in {timeZone.replaceAll("_", " ")}. Check-in opens 30 minutes before the start and closes 30 minutes
        after the end.
      </p>
      <ErrorText>{error}</ErrorText>
      <div className="flex gap-3">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {action}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
