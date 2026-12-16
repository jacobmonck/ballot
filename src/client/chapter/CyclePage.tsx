import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import type { CycleDetail, CycleInfo } from "../../shared/api";
import { change, get } from "./api";
import { LoadError, Panel, useChapter } from "./ChairRoutes";
import { CycleFields } from "./CycleFields";
import { stateText } from "./Cycles";
import { Events } from "./Events";
import { FormEditor } from "./FormEditor";
import { QrCode } from "./QrCode";
import { Registrations } from "./Registrations";

const TABS = { people: "Registrations", events: "Events", form: "Form", share: "Share and dates" } as const;
type Tab = keyof typeof TABS;
// Warns a chair while there's still time to act.
const NEAR_CAP = 0.8;

// One cycle: who registered, the form, and the link to share.
export function CyclePage() {
  const { slug, timeZone } = useChapter();
  const cycleId = useParams().cycleId!;
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const asked = params.get("tab") ?? "";
  const tab = Object.hasOwn(TABS, asked) ? (asked as Tab) : "people";
  const path = `/api/chapters/${slug}/cycles/${cycleId}`;
  const key = ["cycle", slug, cycleId];
  const { data, error } = useQuery({ queryKey: key, queryFn: () => get<CycleDetail>(path) });
  const [unsaved, setUnsaved] = useState(false);

  if (error && !data) return <LoadError error={error} />;
  if (!data) return <p className="text-chalk">Loading</p>;
  const { cycle, form, emails } = data;

  return (
    <>
      <Link to={`/c/${slug}`} className="link type-caption">
        All cycles
      </Link>
      <h1 className="type-display mt-2">{cycle.name}</h1>
      <p className="mt-1 text-chalk">{stateText(cycle, timeZone)}</p>

      {emails.sent >= emails.cap * NEAR_CAP && (
        <p role="status" className="panel mt-5 p-4 text-brass">
          {emails.sent} of today's {emails.cap} emails are used.{" "}
          {emails.sent >= emails.cap
            ? "No codes can be emailed until tomorrow. At events, helpers can still check people in and let in new ones."
            : "At the limit, nobody can be emailed a code until tomorrow."}
        </p>
      )}

      <nav className="mt-6 mb-6 flex flex-wrap gap-2" aria-label="Cycle">
        {(Object.keys(TABS) as Tab[]).map((name) => (
          <button
            key={name}
            type="button"
            className={`btn btn-sm ${name === tab ? "btn-primary" : "btn-secondary"}`}
            aria-current={name === tab ? "page" : undefined}
            onClick={() => {
              if (unsaved && !confirm("Leave without saving your changes to the form?")) return;
              setUnsaved(false);
              setParams({ tab: name }, { replace: true });
            }}
          >
            {TABS[name]}
          </button>
        ))}
      </nav>

      {tab === "people" && (
        <Registrations cyclePath={path} cycle={cycle} questions={form.questions} timeZone={timeZone} />
      )}
      {tab === "events" && <Events cycleId={cycleId} />}
      {tab === "form" && (
        <FormEditor
          form={form}
          onUnsaved={setUnsaved}
          onSave={async (body) => {
            const saved = await change<CycleDetail>("PUT", `${path}/form`, body);
            client.setQueryData(key, saved);
            return saved.form;
          }}
        />
      )}
      {tab === "share" && (
        <div className="space-y-5">
          <Share cycle={cycle} />
          <Panel title="Name and dates">
            <CycleFields
              cycle={cycle}
              timeZone={timeZone}
              action="Save"
              onSave={async (input) => {
                client.setQueryData(key, await change<CycleDetail>("PUT", path, input));
                await client.invalidateQueries({ queryKey: ["cycles", slug] });
              }}
            />
          </Panel>
        </div>
      )}
    </>
  );
}

function Share({ cycle }: { cycle: CycleInfo }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [copied, setCopied] = useState(false);

  return (
    <Panel title="Registration link">
      <div className="flex flex-wrap items-center gap-6">
        <QrCode
          url={cycle.applyUrl}
          label="QR code for the registration link"
          className="size-44 rounded-xl"
          canvasRef={canvas}
        />
        <div className="min-w-0 flex-1 space-y-3">
          <p className="wrap-anywhere">{cycle.applyUrl}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void navigator.clipboard?.writeText(cycle.applyUrl).then(() => setCopied(true))}
            >
              {copied ? "Copied" : "Copy link"}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                const link = document.createElement("a");
                link.href = canvas.current!.toDataURL("image/png");
                link.download = `${cycle.name} registration.png`;
                link.click();
              }}
            >
              Download QR code
            </button>
            <a className="btn btn-secondary" href={cycle.applyUrl} target="_blank" rel="noreferrer">
              Open form
            </a>
          </div>
        </div>
      </div>
    </Panel>
  );
}
