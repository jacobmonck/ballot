import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { PnmRow, RoomCopy, RoomStarted } from "../../shared/api";
import { formatEvent } from "../../shared/time";
import { PnmPhoto } from "../components/PnmPhoto";
import { ProgressBar } from "../components/ProgressBar";
import { saveHostKey } from "../storage";
import { change, get, messageOf } from "./api";
import { ErrorText } from "./Field";

const PHOTOS_PER_REQUEST = 10;
const MAX_PEOPLE = 500;

interface Photos {
  total: number;
  done: number;
  failed: string[];
}

// Starts an ordinary voting room holding the people a chair picks. The host key is saved on this device.
export function StartRoom({
  path,
  people,
  timeZone,
  memberWord,
  onClose,
}: {
  // The cycle's address in the API.
  path: string;
  people: PnmRow[];
  timeZone: string;
  memberWord: string;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const { data: rooms } = useQuery({ queryKey: ["rooms", path], queryFn: () => get<RoomCopy[]>(`${path}/rooms`) });
  const [atLeast, setAtLeast] = useState(0);
  // People left out by hand, so someone who registers while this is open is still included.
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [code, setCode] = useState<string | null>(null);
  const [photos, setPhotos] = useState<Photos | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const eligible = people.filter(({ status, events }) => status === "registered" && events >= atLeast);
  const chosen = eligible.filter(({ id }) => !left.has(id));
  const mostEvents = Math.max(0, ...people.map(({ events }) => events));

  const copyPhotos = async (room: string, pnmIds: string[]) => {
    setPhotos({ total: pnmIds.length, done: 0, failed: [] });
    for (let at = 0; at < pnmIds.length; at += PHOTOS_PER_REQUEST) {
      const batch = pnmIds.slice(at, at + PHOTOS_PER_REQUEST);
      let failed = batch;
      try {
        ({ failed } = await change<{ failed: string[] }>("POST", `${path}/rooms/${room}/photos`, { pnmIds: batch }));
      } catch {
        // The whole batch can be tried again.
      }
      setPhotos(
        (current) =>
          current && { ...current, done: current.done + batch.length, failed: [...current.failed, ...failed] },
      );
    }
  };

  const start = async () => {
    setError(null);
    setBusy(true);
    try {
      const room = await change<RoomStarted>("POST", `${path}/rooms`, { pnmIds: chosen.map(({ id }) => id) });
      saveHostKey(room.code, room.hostKey);
      setCode(room.code);
      void client.invalidateQueries({ queryKey: ["rooms", path] });
      if (room.pnmIds.length > 0) void copyPhotos(room.code, room.pnmIds);
    } catch (failure) {
      setError(messageOf(failure));
      void client.invalidateQueries({ queryKey: ["pnms"] });
    } finally {
      setBusy(false);
    }
  };

  if (code) {
    const running = photos !== null && photos.done < photos.total;
    return (
      <section className="panel p-5">
        <h2 className="type-title">Room {code} is ready</h2>
        <p className="mt-1 text-chalk">Run the vote from this device. Only it can open the host screen.</p>
        <a className="btn btn-lg btn-primary mt-5" href={`/host/${code}`} target="_blank" rel="noreferrer">
          Open the host screen
        </a>
        {photos && (
          <div className="mt-6" aria-live="polite">
            <p className="tabular-nums">
              {running ? "Copying photos. Keep this page open." : "Photos copied:"} {photos.done - photos.failed.length}{" "}
              of {photos.total}
            </p>
            <div className="mt-2">
              <ProgressBar value={photos.done} max={photos.total} label="Photos copied" />
            </div>
            {!running && photos.failed.length > 0 && (
              <button
                type="button"
                className="btn btn-secondary mt-3"
                onClick={() => void copyPhotos(code, photos.failed)}
              >
                Try the other {photos.failed.length} again
              </button>
            )}
          </div>
        )}
        <button type="button" className="link mt-6 block" disabled={running} onClick={onClose}>
          Done
        </button>
      </section>
    );
  }

  return (
    <section>
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="type-title">Start a voting room</h2>
        <button type="button" className="link" onClick={onClose}>
          Cancel
        </button>
      </div>
      <p className="mt-1 text-chalk">
        Copies each person's name, photo, and the answers every {memberWord} may see. Later changes here don't reach the
        room.
      </p>

      {mostEvents > 0 && (
        <label className="mt-5 flex items-center gap-3">
          Came to at least
          <select
            className="field w-auto py-1.5 pr-2 pl-3"
            value={atLeast}
            onChange={(event) => setAtLeast(Number(event.target.value))}
          >
            {Array.from({ length: mostEvents + 1 }, (_, events) => (
              <option key={events} value={events}>
                {events} {events === 1 ? "event" : "events"}
              </option>
            ))}
          </select>
        </label>
      )}

      <ul className="panel mt-5 max-h-112 divide-y divide-hairline overflow-y-auto">
        {eligible.map((person) => (
          <li key={person.id}>
            <label className="flex items-center gap-3.5 px-4 py-2.5">
              <input
                type="checkbox"
                className="size-5 shrink-0 accent-brass"
                checked={!left.has(person.id)}
                onChange={(event) => {
                  const next = new Set(left);
                  if (event.target.checked) next.delete(person.id);
                  else next.add(person.id);
                  setLeft(next);
                }}
              />
              <PnmPhoto
                name={person.name}
                url={person.photoUrl}
                lazy
                className="size-10 shrink-0 rounded-full text-sm"
              />
              <span className="min-w-0 flex-1 truncate">{person.name}</span>
              <span className="type-caption shrink-0 text-chalk">
                {person.events} {person.events === 1 ? "event" : "events"}
              </span>
            </label>
          </li>
        ))}
        {eligible.length === 0 && <li className="p-4 text-chalk">Nobody matches.</li>}
      </ul>

      <ErrorText>
        {chosen.length > MAX_PEOPLE ? `A room holds up to ${MAX_PEOPLE} people. Choose fewer.` : error}
      </ErrorText>
      <button
        type="button"
        className="btn btn-primary mt-5"
        disabled={busy || chosen.length === 0 || chosen.length > MAX_PEOPLE}
        onClick={() => void start()}
      >
        Start a room with {chosen.length} {chosen.length === 1 ? "person" : "people"}
      </button>

      {rooms && rooms.length > 0 && (
        <div className="mt-8">
          <h3 className="type-headline">Earlier rooms</h3>
          <ul className="mt-1 text-chalk">
            {rooms.map((room) => (
              <li key={room.code}>
                <span className="text-ivory">{room.code}</span>, {formatEvent(room.createdAt, timeZone)}
              </li>
            ))}
          </ul>
          <p className="type-caption mt-2 text-chalk">
            Each opens on the device that started it, and is erased after 30 days without use.
          </p>
        </div>
      )}
    </section>
  );
}
