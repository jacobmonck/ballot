import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import type { ChairEvent } from "../../shared/api";
import { formatEvent } from "../../shared/time";
import { change, get, messageOf } from "./api";
import { LoadError, Panel, useChapter } from "./ChairRoutes";
import { EventFields, type EventInput } from "./EventFields";
import { ErrorText } from "./Field";

export const eventsKey = (slug: string, cycleId: string) => ["events", slug, cycleId];

// A cycle's events for chairs: add, change, delete, and print their codes.
export function Events({ cycleId }: { cycleId: string }) {
  const { slug, timeZone } = useChapter();
  const client = useQueryClient();
  const path = `/api/chapters/${slug}/cycles/${cycleId}/events`;
  const key = eventsKey(slug, cycleId);
  const { data: events, error } = useQuery({ queryKey: key, queryFn: () => get<ChairEvent[]>(path) });
  // The event being edited, or "new".
  const [editing, setEditing] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  if (error && !events) return <LoadError error={error} />;
  if (!events) return <p className="text-chalk">Loading</p>;

  const save = (id?: string) => async (input: EventInput) => {
    await change(id ? "PUT" : "POST", id ? `${path}/${id}` : path, input);
    await client.invalidateQueries({ queryKey: key });
    setEditing(null);
  };

  const remove = async ({ id, title, here }: ChairEvent) => {
    const people = `${here} ${here === 1 ? "check-in is" : "check-ins are"} deleted with it.`;
    if (!confirm(`Delete ${title}? ${people}`)) return;
    setProblem(null);
    try {
      await change("DELETE", `${path}/${id}`);
      await client.invalidateQueries({ queryKey: key });
    } catch (failure) {
      setProblem(messageOf(failure));
    }
  };

  return (
    <div className="space-y-5">
      {editing === "new" || events.length === 0 ? (
        <Panel title={events.length === 0 ? "Add your first event" : "New event"}>
          <EventFields timeZone={timeZone} action="Add event" onSave={save()} onCancel={() => setEditing(null)} />
        </Panel>
      ) : (
        <button type="button" className="btn btn-secondary" onClick={() => setEditing("new")}>
          New event
        </button>
      )}
      <ErrorText>{problem}</ErrorText>

      {events.map((event) =>
        editing === event.id ? (
          <Panel key={event.id} title={`Edit ${event.title}`}>
            <EventFields
              event={event}
              timeZone={timeZone}
              action="Save"
              onSave={save(event.id)}
              onCancel={() => setEditing(null)}
            />
          </Panel>
        ) : (
          <section key={event.id} className="panel p-5">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <h2 className="type-title wrap-anywhere">{event.title}</h2>
                <p className="wrap-anywhere text-chalk">
                  {formatEvent(event.startsAt, timeZone)}, {event.place}
                </p>
              </div>
              <p className="shrink-0 text-right">
                <span className="type-title block tabular-nums">{event.here}</span>
                <span className="type-caption text-chalk">came</span>
              </p>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">
              <Link className="btn btn-sm btn-primary" to={`/c/${slug}/events/${event.id}`}>
                Open list
              </Link>
              <Link className="btn btn-sm btn-secondary" to={`/c/${slug}/cycles/${cycleId}/events/${event.id}/print`}>
                Print code
              </Link>
              <button type="button" className="link" onClick={() => setEditing(event.id)}>
                Edit
              </button>
              <button type="button" className="link" onClick={() => void remove(event)}>
                Delete
              </button>
            </div>
          </section>
        ),
      )}
    </div>
  );
}
