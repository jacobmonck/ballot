import { useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { CycleInfo, PnmDetail, PnmRow } from "../../shared/api";
import type { Question } from "../../shared/registration";
import { formatZoned } from "../../shared/time";
import { PnmPhoto } from "../components/PnmPhoto";
import { Sheet } from "../components/Sheet";
import { ApiFailure, change, get, getFile, messageOf } from "./api";
import { LoadError, useChapter } from "./ChairRoutes";
import { ErrorText } from "./Field";
import { signInPath } from "./SignIn";
import { StartRoom } from "./StartRoom";

// Rarely needed, and it brings a validator the other pages don't use.
const ImportPeople = lazy(() => import("./ImportPeople"));

// New registrations show up on their own while a chair watches.
const REFRESH_MS = 15_000;

export function Registrations({
  cyclePath,
  cycle,
  questions,
  timeZone,
}: {
  cyclePath: string;
  cycle: CycleInfo;
  questions: Question[];
  timeZone: string;
}) {
  const path = `${cyclePath}/pnms`;
  const { memberWord } = useChapter();
  const navigate = useNavigate();
  const { data: people, error } = useQuery({
    queryKey: ["pnms", path],
    queryFn: () => get<PnmRow[]>(path),
    refetchInterval: REFRESH_MS,
  });
  const [search, setSearch] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [task, setTask] = useState<"import" | "room" | null>(null);

  if (error && !people) return <LoadError error={error} />;
  if (!people) return <p className="text-chalk">Loading</p>;

  const day = new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric" });
  const wanted = search.trim().toLowerCase();
  const shown = people.filter(({ name, preferredName, summary }) =>
    `${name} ${preferredName ?? ""} ${summary}`.toLowerCase().includes(wanted),
  );

  const download = async () => {
    setProblem(null);
    try {
      const url = URL.createObjectURL(await getFile(`${path}/export`));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${cycle.name} registrations.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.code === "sign_in_again") navigate(signInPath(true));
      else setProblem(messageOf(failure));
    }
  };

  if (task === "room") {
    return (
      <StartRoom
        path={cyclePath}
        people={people}
        timeZone={timeZone}
        memberWord={memberWord}
        onClose={() => setTask(null)}
      />
    );
  }
  if (task === "import") {
    return (
      <Suspense fallback={<p className="text-chalk">Loading</p>}>
        <ImportPeople path={path} questions={questions} onClose={() => setTask(null)} />
      </Suspense>
    );
  }

  const importButton = (
    <button type="button" className="btn btn-secondary" onClick={() => setTask("import")}>
      Import CSV
    </button>
  );

  if (people.length === 0) {
    return (
      <div className="panel p-6">
        <p className="mb-4 text-chalk">
          Nobody has registered yet. Share the link to get started, or bring in people from another form.
        </p>
        {importButton}
      </div>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="search"
          className="field min-w-0 flex-1"
          placeholder={`Search ${people.length} registered`}
          aria-label="Search registrations"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <button type="button" className="btn btn-secondary" onClick={() => void download()}>
          Download CSV
        </button>
        {importButton}
        <button type="button" className="btn btn-primary" onClick={() => setTask("room")}>
          Start a voting room
        </button>
      </div>
      <p className="type-caption mt-2 text-chalk">
        The file leaves Ballot's protection. Keep it private, and delete it when you're done.
      </p>
      <ErrorText>{problem}</ErrorText>

      <ul className="mt-4">
        {shown.map((person) => (
          <li key={person.id}>
            <button
              type="button"
              className="flex w-full items-center gap-3.5 rounded-2xl px-2 py-2.5 text-left transition-colors hover:bg-ivory/5 active:bg-ivory/10"
              onClick={() => setOpenId(person.id)}
            >
              <PnmPhoto
                name={person.name}
                url={person.photoUrl}
                lazy
                className="size-12 shrink-0 rounded-full text-sm"
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[1.0625rem] font-medium">
                  {person.name}
                  {person.preferredName && <span className="text-chalk"> ({person.preferredName})</span>}
                </span>
                <span className="block truncate text-chalk">{person.summary}</span>
              </span>
              <span className="type-caption shrink-0 text-right text-chalk">
                {person.status === "withdrawn" ? (
                  <span className="text-alert">Withdrawn</span>
                ) : (
                  (unconfirmedText(person) ?? day.format(person.createdAt))
                )}
                {person.events > 0 && (
                  <span className="block">
                    {person.events} {person.events === 1 ? "event" : "events"}
                  </span>
                )}
              </span>
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="py-4 text-chalk">Nobody matches "{search}".</li>}
      </ul>

      <Sheet open={openId !== null} title="Registration" onClose={() => setOpenId(null)}>
        {openId && <Detail path={path} id={openId} timeZone={timeZone} onErased={() => setOpenId(null)} />}
      </Sheet>
    </>
  );
}

const unconfirmedText = ({ imported, unconfirmed }: PnmRow) =>
  unconfirmed ? (imported ? "Imported" : "Email not confirmed") : null;

function Detail({
  path,
  id,
  timeZone,
  onErased,
}: {
  path: string;
  id: string;
  timeZone: string;
  onErased: () => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const { data: person, error } = useQuery({
    queryKey: ["pnm", path, id],
    queryFn: () => get<PnmDetail>(`${path}/${id}`),
  });
  const [problem, setProblem] = useState<string | null>(null);

  if (error) return <p className="px-2 py-4 text-alert">{messageOf(error)}</p>;
  if (!person) return <p className="px-2 py-4 text-chalk">Loading</p>;

  const erase = async () => {
    const warning = `Erase ${person.name}? Their registration and photo are deleted for good, and they can't undo it. Voting rooms lose their details too, but files someone already downloaded aren't affected.`;
    if (!confirm(warning)) return;
    setProblem(null);
    try {
      await change("DELETE", `${path}/${id}`);
      client.removeQueries({ queryKey: ["pnm", path, id] });
      onErased();
      await Promise.all(["pnms", "cycle", "cycles"].map((name) => client.invalidateQueries({ queryKey: [name] })));
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.code === "sign_in_again") navigate(signInPath(true));
      else setProblem(messageOf(failure));
    }
  };

  return (
    <div className="px-2 pt-2 pb-4">
      <PnmPhoto name={person.name} url={person.photoUrl} className="aspect-square w-full rounded-2xl text-5xl" />
      <h3 className="type-title mt-4 wrap-anywhere">{person.name}</h3>
      {person.preferredName && <p className="text-chalk">Goes by {person.preferredName}</p>}
      <p className="wrap-anywhere text-chalk">
        {person.email} {person.unconfirmed && <span className="type-caption text-brass">Not confirmed</span>}
      </p>
      <p className="type-caption mt-1 text-chalk">
        {person.status === "withdrawn" ? "Withdrawn. Registered" : "Registered"}{" "}
        {formatZoned(person.createdAt, timeZone)}
      </p>

      {person.attended.length > 0 && (
        <p className="mt-4 wrap-anywhere">
          <span className="type-caption block text-chalk">Came to</span>
          {person.attended.map(({ title }) => title).join(", ")}
        </p>
      )}
      <dl className="mt-5 space-y-4">
        {person.answers.map(({ label, answer, audience }) => (
          <div key={label}>
            <dt className="type-caption text-chalk">
              {label} {audience === "chairs" && <span className="text-brass">Chairs only</span>}
            </dt>
            <dd className="mt-0.5 wrap-anywhere whitespace-pre-wrap">{answer || "Not answered"}</dd>
          </div>
        ))}
      </dl>
      <ErrorText>{problem}</ErrorText>
      <button type="button" className="btn btn-danger mt-7 w-full" onClick={() => void erase()}>
        Erase this person
      </button>
    </div>
  );
}
