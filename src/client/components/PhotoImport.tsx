import { useEffect, useRef, useState } from "react";
import { isDrivePhoto } from "../../shared/csv";
import type { Pnm } from "../../shared/protocol";
import { CONCURRENT_PHOTOS, type PhotoFailure, savePhoto } from "../savePhoto";
import { ProgressBar } from "./ProgressBar";

const saveOne = (code: string, hostKey: string, pnmId: string) =>
  savePhoto(() =>
    fetch(`/api/rooms/${code}/photos/${pnmId}`, { method: "POST", headers: { Authorization: `Bearer ${hostKey}` } }),
  );

// Copies Drive photos into the app's own storage once, so a room full of phones never loads from Drive.
// The list comes from the room, so a reloaded host screen carries on where it stopped.
export function PhotoImport({ code, hostKey, pnms }: { code: string; hostKey: string; pnms: Pnm[] }) {
  const pending = pnms.filter(({ photoUrl }) => photoUrl && isDrivePhoto(photoUrl));
  const pendingKey = pending.map(({ id }) => id).join();
  const saved = pnms.filter(({ photoUrl }) => photoUrl?.startsWith("/photos/")).length;
  const [failures, setFailures] = useState<Record<string, PhotoFailure>>({});
  // Bumped by Try again, to queue the failed photos a second time.
  const [round, setRound] = useState(0);

  // One shared queue drained by up to CONCURRENT_PHOTOS workers. `queued` stops a photo being
  // added twice while it's still on its way.
  const queued = useRef(new Set<string>());
  const queue = useRef<string[]>([]);
  const workers = useRef(0);

  useEffect(() => {
    const work = async () => {
      workers.current++;
      for (let pnmId = queue.current.shift(); pnmId; pnmId = queue.current.shift()) {
        const failure = await saveOne(code, hostKey, pnmId);
        if (failure) setFailures((current) => ({ ...current, [pnmId!]: failure }));
      }
      workers.current--;
    };

    // Queues photos that weren't queued yet, then starts as many workers as there's work for.
    for (const id of pendingKey ? pendingKey.split(",") : []) {
      if (queued.current.has(id)) continue;
      queued.current.add(id);
      queue.current.push(id);
    }
    while (workers.current < CONCURRENT_PHOTOS && workers.current < queue.current.length) void work();
  }, [code, hostKey, pendingKey, round]);

  if (pending.length === 0) return null;

  const failed = pending.filter(({ id }) => failures[id]);
  const notShared = failed.filter(({ id }) => failures[id] === "not_shared").length;
  const running = failed.length < pending.length;
  const total = saved + pending.length;

  return (
    <section className="panel mb-5 p-5" aria-live="polite">
      <h2 className="type-headline tabular-nums">
        {running ? `Saving photos: ${saved} of ${total}` : `${saved} of ${total} photos saved`}
      </h2>
      <div className="mt-3">
        <ProgressBar value={saved} max={total} label="Photos saved" />
      </div>

      {!running && (
        <>
          <p className="mt-3 text-chalk">
            {notShared > 0
              ? `${notShared} photos are private. In Google Drive, share their folder with Anyone with the link, then try again.`
              : `${failed.length} photos could not be saved.`}{" "}
            Until then, those PNMs show initials on phones.
          </p>

          <button
            type="button"
            className="btn btn-secondary mt-3"

            onClick={() => {
              queued.current.clear();
              setFailures({});
              setRound(round + 1);
            }}
          >
            Try again
          </button>
        </>
      )}
    </section>
  );
}
