import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import type { ChairEvent } from "../../shared/api";
import { formatZoned } from "../../shared/time";
import { CenteredMessage } from "../components/Status";
import { get } from "./api";
import { LoadError, useChapter } from "./ChairRoutes";
import { eventsKey } from "./Events";
import { QrCode } from "./QrCode";

// One sheet to tape up by the door.
export function EventPoster() {
  const { slug, name, timeZone } = useChapter();
  const { cycleId, eventId } = useParams() as { cycleId: string; eventId: string };
  const { data: events, error } = useQuery({
    queryKey: eventsKey(slug, cycleId),
    queryFn: () => get<ChairEvent[]>(`/api/chapters/${slug}/cycles/${cycleId}/events`),
  });

  if (error && !events) return <LoadError error={error} />;
  if (!events) return <p className="text-chalk">Loading</p>;
  const event = events.find(({ id }) => id === eventId);
  if (!event) return <CenteredMessage title="This event was deleted" />;

  return (
    <>
      <div className="mb-6 flex items-center justify-between gap-4 print:hidden">
        <Link className="link" to={`/c/${slug}/cycles/${cycleId}?tab=events`}>
          Back to events
        </Link>
        <button type="button" className="btn btn-primary" onClick={() => window.print()}>
          Print
        </button>
      </div>
      <article className="mx-auto max-w-xl rounded-2xl bg-white px-8 py-10 text-center text-black print:rounded-none print:py-0">
        <p className="text-2xl font-medium wrap-anywhere">{name}</p>
        <h1 className="mt-2 text-5xl font-bold wrap-anywhere">{event.title}</h1>
        <p className="mt-3 text-xl">{formatZoned(event.startsAt, timeZone)}</p>
        <QrCode
          url={event.checkInUrl}
          label={`Check-in code for ${event.title}`}
          className="mx-auto mt-4 w-full max-w-md"
        />
        <p className="text-3xl font-bold">Scan to check in</p>
        <p className="mt-3 text-lg wrap-anywhere">{event.checkInUrl.replace(/^https?:\/\//, "")}</p>
      </article>
    </>
  );
}
