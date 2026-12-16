import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import type { ImportSummary } from "../../shared/api";
import { isDrivePhoto, parseCsv } from "../../shared/csv";
import { buildPeople, guessImportColumn, type ImportColumn, MAX_IMPORT_ROWS } from "../../shared/importPeople";
import type { Question } from "../../shared/registration";
import { ProgressBar } from "../components/ProgressBar";
import { CONCURRENT_PHOTOS, savePhoto } from "../savePhoto";
import { change, messageOf } from "./api";
import { ErrorText } from "./Field";

const MAX_UNUSABLE_SHOWN = 10;

interface PhotoJob {
  pnmId: string;
  url: string;
}

interface Photos {
  total: number;
  done: number;
  // Those to try again.
  failed: PhotoJob[];
  notShared: number;
}

// Brings in people who signed up in another form: choose a file, match its columns, check the counts, import.
export default function ImportPeople({
  path,
  questions,
  onClose,
}: {
  path: string;
  questions: Question[];
  onClose: () => void;
}) {
  const client = useQueryClient();
  const [text, setText] = useState("");
  const rows = useMemo(() => parseCsv(text), [text]);
  const headers = useMemo(() => rows[0] ?? [], [rows]);
  // Keyed by position and header, so another file starts from fresh guesses.
  const [overrides, setOverrides] = useState<Record<string, ImportColumn>>({});
  const columns = useMemo(
    () => headers.map((header, index) => overrides[`${index}:${header}`] ?? guessImportColumn(header, questions)),
    [headers, overrides, questions],
  );
  const { people, repeated, unusable } = useMemo(() => buildPeople(rows, columns), [rows, columns]);
  const [checked, setChecked] = useState<ImportSummary | null>(null);
  const [saved, setSaved] = useState<ImportSummary | null>(null);
  const [photos, setPhotos] = useState<Photos | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const copyPhotos = async (jobs: PhotoJob[]) => {
    const queue = [...jobs];
    setPhotos({ total: jobs.length, done: 0, failed: [], notShared: 0 });
    const work = async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        const { pnmId, url } = job;
        const failure = await savePhoto(() =>
          fetch(`${path}/${pnmId}/photo`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url }),
          }),
        );
        const failedJob = { pnmId, url };
        setPhotos(
          (current) =>
            current && {
              ...current,
              done: current.done + 1,
              failed: failure ? [...current.failed, failedJob] : current.failed,
              notShared: current.notShared + (failure === "not_shared" ? 1 : 0),
            },
        );
      }
    };
    await Promise.all(Array.from({ length: CONCURRENT_PHOTOS }, work));
    await client.invalidateQueries({ queryKey: ["pnms", path] });
  };

  const send = async (preview: boolean) => {
    setError(null);
    setBusy(true);
    try {
      const body = { preview, people: people.map(({ email, name, answers }) => ({ email, name, answers })) };
      const summary = await change<ImportSummary>("POST", `${path}/import`, body);
      if (preview) {
        setChecked(summary);
        return;
      }
      setSaved(summary);
      const urls = new Map(people.map(({ email, photoUrl }) => [email, photoUrl]));
      const jobs = summary.people.flatMap(({ email, pnmId, needsPhoto }) => {
        const url = urls.get(email);
        return needsPhoto && pnmId && url && isDrivePhoto(url) ? [{ pnmId, url }] : [];
      });
      await Promise.all(["pnms", "cycle", "cycles"].map((name) => client.invalidateQueries({ queryKey: [name] })));
      if (jobs.length > 0) void copyPhotos(jobs);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  const load = (next: string) => {
    setText(next);
    setChecked(null);
    setError(null);
  };

  if (saved) {
    const running = photos !== null && photos.done < photos.total;
    const copied = photos ? photos.done - photos.failed.length : 0;
    return (
      <section className="panel p-5" aria-live="polite">
        <h2 className="type-title">
          {saved.added} {saved.added === 1 ? "person" : "people"} imported
        </h2>
        {saved.existing > 0 && (
          <p className="text-chalk">{saved.existing} were already registered, and weren't changed.</p>
        )}
        {photos && (
          <div className="mt-5">
            <p className="tabular-nums">
              {running ? "Copying photos. Keep this page open." : "Photos copied:"} {copied} of {photos.total}
            </p>
            <div className="mt-2">
              <ProgressBar value={photos.done} max={photos.total} label="Photos copied" />
            </div>
            {!running && photos.failed.length > 0 && (
              <>
                <p className="mt-3 text-chalk">
                  {photos.notShared > 0
                    ? `${photos.notShared} photos are private. In Google Drive, share their folder with Anyone with the link, then try again.`
                    : `${photos.failed.length} photos couldn't be copied.`}
                </p>
                <button type="button" className="btn btn-secondary mt-3" onClick={() => void copyPhotos(photos.failed)}>
                  Try again
                </button>
              </>
            )}
          </div>
        )}
        <button type="button" className="btn btn-primary mt-5" disabled={running} onClick={onClose}>
          Done
        </button>
      </section>
    );
  }

  const unmatched = headers.filter((header, index) => header && columns[index] === "ignore");
  const tooMany = people.length > MAX_IMPORT_ROWS;

  return (
    <section>
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="type-title">Import people</h2>
        <button type="button" className="link" onClick={onClose}>
          Cancel
        </button>
      </div>
      <p className="mt-1 text-chalk">
        For people who signed up in another form. Each needs a name and an email. Nobody is emailed, and anyone already
        registered stays as they are.
      </p>
      <label className="mt-4 block">
        <span className="type-headline">Choose a CSV file</span>
        <input
          type="file"
          accept=".csv,.tsv,text/csv"
          className="mt-2 block text-chalk"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void file.text().then(load);
          }}
        />
      </label>
      <label className="mt-4 block">
        <span className="type-headline">Or paste rows from a spreadsheet</span>
        <textarea
          className="field mt-2 h-32 resize-y text-sm"
          value={text}
          onChange={(event) => load(event.target.value)}
        />
      </label>

      {headers.length > 0 && (
        <>
          <h3 className="type-headline mt-6">Match each column</h3>
          <div className="panel mt-2 max-h-80 divide-y divide-hairline overflow-y-auto">
            {headers.map((header, index) => (
              <label key={`${index}:${header}`} className="flex items-center justify-between gap-4 px-4 py-2.5">
                <span className="min-w-0 truncate">{header || `Column ${index + 1}`}</span>
                <select
                  className="field w-40 shrink-0 py-1.5 pr-2 pl-3 text-sm sm:w-72"
                  value={columns[index]}
                  onChange={(event) => {
                    setChecked(null);
                    setOverrides({ ...overrides, [`${index}:${header}`]: event.target.value as ImportColumn });
                  }}
                >
                  <option value="ignore">Ignore</option>
                  <option value="name">Name</option>
                  <option value="email">Email</option>
                  <option value="photo">Photo link</option>
                  {questions.map(({ id, label }) => (
                    <option key={id} value={`question:${id}`}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          {unmatched.length > 0 && (
            <p className="type-caption mt-2 text-chalk">
              Ignored columns aren't saved. To keep one, add its question to the form first, then import.
            </p>
          )}

          <h3 className="type-headline mt-6">Before you import</h3>
          <ul className="mt-1 text-chalk">
            <li>
              {people.length} {people.length === 1 ? "person" : "people"} found
              {checked && `: ${checked.added} new, ${checked.existing} already registered`}
            </li>
            {repeated > 0 && <li>{repeated} repeated emails. The last row for each is used.</li>}
            {unusable.slice(0, MAX_UNUSABLE_SHOWN).map(({ row, reason }) => (
              <li key={row} className="text-alert">
                Row {row}: {reason}
              </li>
            ))}
            {unusable.length > MAX_UNUSABLE_SHOWN && (
              <li className="text-alert">And {unusable.length - MAX_UNUSABLE_SHOWN} more rows that can't be used</li>
            )}
            {tooMany && <li className="text-alert">Import up to {MAX_IMPORT_ROWS} at a time. Split the file.</li>}
          </ul>
          {columns.includes("photo") && (
            <p className="type-caption mt-2 text-chalk">
              Only Google Drive photos are copied. Share them with Anyone with the link until that's done.
            </p>
          )}
          <ErrorText>{error}</ErrorText>
          <button
            type="button"
            className="btn btn-primary mt-5"
            disabled={busy || people.length === 0 || tooMany || checked?.people.length === 0}
            onClick={() => void send(!checked)}
          >
            {checked ? `Import ${checked.added} new` : "Check for people already registered"}
          </button>
        </>
      )}
    </section>
  );
}
