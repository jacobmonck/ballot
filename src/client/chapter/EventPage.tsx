import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { Attendance, EventInfo, Roster, RosterPerson } from "../../shared/api";
import { helperMayCorrect } from "../../shared/events";
import { formatEvent, formatTime } from "../../shared/time";
import { PnmPhoto } from "../components/PnmPhoto";
import { ApiFailure, change, get, messageOf } from "./api";
import { LoadError, useChapter } from "./ChairRoutes";
import { ErrorText } from "./Field";

// People arrive in bursts, so the list keeps up. The names change rarely and cost more to read.
const ATTENDANCE_MS = 5_000;
const ROSTER_MS = 60_000;

// A helper's home: the events they can check people in to.
export function EventList() {
  const { slug, timeZone } = useChapter();
  const { data: events, error } = useQuery({
    queryKey: ["door-events", slug],
    queryFn: () => get<EventInfo[]>(`/api/chapters/${slug}/events`),
  });
  if (error && !events) return <LoadError error={error} />;
  if (!events) return <p className="text-chalk">Loading</p>;

  return (
    <div className="space-y-5">
      <h1 className="type-display">Events</h1>
      {events.length === 0 && <p className="panel p-6 text-chalk">No events yet. A recruitment chair adds them.</p>}
      {events.map((event) => (
        <Link
          key={event.id}
          to={`/c/${slug}/events/${event.id}`}
          className="panel flex items-center justify-between gap-4 p-5 transition-colors hover:bg-ivory/10"
        >
          <span className="min-w-0">
            <span className="type-title block wrap-anywhere">{event.title}</span>
            <span className="wrap-anywhere text-chalk">
              {formatEvent(event.startsAt, timeZone)}, {event.place}
            </span>
          </span>
          <span className="type-title shrink-0 tabular-nums">{event.here}</span>
        </Link>
      ))}
    </div>
  );
}

// Who is here and who isn't yet, for helpers and chairs at the door.
export function EventPage() {
  const { slug, timeZone, roles } = useChapter();
  const eventId = useParams().eventId!;
  const client = useQueryClient();
  const path = `/api/chapters/${slug}/events/${eventId}`;
  const rosterKey = ["roster", eventId];
  const attendanceKey = ["attendance", eventId];
  const { data: roster, error } = useQuery({
    queryKey: rosterKey,
    queryFn: () => get<Roster>(path),
    refetchInterval: ROSTER_MS,
  });
  const {
    data: attendance,
    error: attendanceError,
    dataUpdatedAt: now,
  } = useQuery({
    queryKey: attendanceKey,
    queryFn: () => get<Attendance>(`${path}/attendance`),
    refetchInterval: ATTENDANCE_MS,
  });
  const [search, setSearch] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const people = useMemo(() => new Map(roster?.people.map((person) => [person.id, person])), [roster]);
  // Someone who registered a moment ago is on the list before their name is.
  const unknown = attendance?.here
    .filter(({ pnmId }) => roster && !people.has(pnmId))
    .map(({ pnmId }) => pnmId)
    .join();
  useEffect(() => {
    if (unknown) void client.invalidateQueries({ queryKey: ["roster", eventId] });
  }, [client, eventId, unknown]);

  if (error && !roster) return <LoadError error={error} />;
  if (attendanceError && !attendance) return <LoadError error={attendanceError} />;
  if (!roster || !attendance) return <p className="text-chalk">Loading</p>;

  const { event } = roster;
  const chair = roles.includes("chair");
  const editable = chair || helperMayCorrect(event, now);
  const arrived = new Map(attendance.here.map(({ pnmId, at }) => [pnmId, at]));
  const wanted = search.trim().toLowerCase();
  const matches = ({ name, preferredName }: RosterPerson) =>
    `${name} ${preferredName ?? ""}`.toLowerCase().includes(wanted);
  const here = attendance.here.flatMap(({ pnmId }) => people.get(pnmId) ?? []).filter(matches);
  // Someone who withdrew only shows up when searched for.
  const missing = roster.people.filter(
    (person) => !arrived.has(person.id) && matches(person) && (person.status !== "withdrawn" || wanted),
  );

  const act = async (id: string, action: () => Promise<unknown>) => {
    setProblem(null);
    setBusy(id);
    try {
      await action();
    } catch (failure) {
      setProblem(messageOf(failure));
    }
    await Promise.all([rosterKey, attendanceKey].map((queryKey) => client.invalidateQueries({ queryKey })));
    setBusy(null);
  };

  const checkIn = ({ id, name, status }: RosterPerson) => {
    const rejoin = status === "withdrawn";
    if (rejoin && !confirm(`${name} withdrew. Check them in and register them again?`)) return;
    void act(id, () => change("PUT", `${path}/attendance/${id}`, { rejoin }));
  };
  const letIn = (id: string, name: string) =>
    void act(id, async () => {
      const send = (rejoin: boolean) => change("POST", `${path}/waiting/${id}`, { rejoin });
      try {
        await send(false);
      } catch (failure) {
        if (!(failure instanceof ApiFailure && failure.code === "withdrawn")) throw failure;
        if (confirm(`The person with ${name}'s email withdrew. Let them in and register them again?`)) await send(true);
      }
    });
  const undo = ({ id, name }: RosterPerson) => {
    if (confirm(`Take ${name} off the list?`)) void act(id, () => change("DELETE", `${path}/attendance/${id}`));
  };

  return (
    <>
      <Link to={chair ? `/c/${slug}/cycles/${event.cycleId}?tab=events` : `/c/${slug}`} className="link type-caption">
        All events
      </Link>
      <div className="mt-2 flex items-start justify-between gap-4">
        <h1 className="type-display min-w-0 wrap-anywhere">{event.title}</h1>
        <p className="type-title shrink-0 tabular-nums" aria-live="polite">
          {attendance.here.length} here
        </p>
      </div>
      <p className="mt-1 wrap-anywhere text-chalk">
        {formatEvent(event.startsAt, timeZone)}, {event.place}
      </p>
      {attendanceError && (
        <p role="status" className="panel mt-5 p-4 text-alert">
          This list may be out of date. {messageOf(attendanceError)}
        </p>
      )}
      <input
        type="search"
        className="field mt-6"
        placeholder="Search names"
        aria-label="Search names"
        value={search}
        onChange={(typed) => setSearch(typed.target.value)}
      />
      <ErrorText>{problem}</ErrorText>

      {attendance.waiting.length > 0 && (
        <section className="panel mt-7 p-5">
          <h2 className="type-headline">Waiting for a code ({attendance.waiting.length})</h2>
          <p className="text-chalk">
            They signed up here but haven't confirmed their email. Let in people you can see.
          </p>
          <ul className="mt-2">
            {attendance.waiting.map(({ id, name }) => (
              <li key={id} className="flex items-center gap-3.5 py-2">
                <span className="min-w-0 flex-1 text-[1.0625rem] font-medium wrap-anywhere">{name}</span>
                <button
                  type="button"
                  className="btn btn-sm btn-primary shrink-0"
                  disabled={busy === id}
                  onClick={() => letIn(id, name)}
                >
                  Let them in
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <People title={`Here (${here.length})`} people={here}>
        {(person) => (
          <>
            <span className="type-caption text-chalk tabular-nums">
              {formatTime(arrived.get(person.id)!, timeZone)}
            </span>
            {editable && (
              <button type="button" className="link" disabled={busy === person.id} onClick={() => undo(person)}>
                Undo
              </button>
            )}
          </>
        )}
      </People>
      <People title={`Not here yet (${missing.length})`} people={missing}>
        {(person) => (
          <>
            {person.status === "withdrawn" && <span className="type-caption text-alert">Withdrew</span>}
            {editable && (
              <button
                type="button"
                className="btn btn-sm btn-secondary"
                disabled={busy === person.id}
                onClick={() => checkIn(person)}
              >
                Check in
              </button>
            )}
          </>
        )}
      </People>
      {roster.people.length === 0 && attendance.waiting.length === 0 && (
        <p className="mt-6 text-chalk">
          Nobody has registered yet. People appear here once they register or scan the event's code.
        </p>
      )}
      {roster.people.length > 0 && wanted && here.length + missing.length === 0 && (
        <p className="mt-6 text-chalk">Nobody matches "{search}".</p>
      )}
    </>
  );
}

function People({
  title,
  people,
  children,
}: {
  title: string;
  people: RosterPerson[];
  children: (person: RosterPerson) => ReactNode;
}) {
  if (people.length === 0) return null;
  return (
    <section className="mt-7">
      <h2 className="type-headline text-chalk">{title}</h2>
      <ul className="mt-1">
        {people.map((person) => (
          <li key={person.id} className="flex items-center gap-3.5 py-2.5">
            <PnmPhoto
              name={person.name}
              url={person.photoUrl}
              lazy
              className="size-14 shrink-0 rounded-full text-base"
            />
            <span className="min-w-0 flex-1 text-[1.0625rem] font-medium wrap-anywhere">
              {person.name}
              {person.preferredName && <span className="text-chalk"> ({person.preferredName})</span>}
            </span>
            <span className="flex shrink-0 items-center gap-3">{children(person)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
