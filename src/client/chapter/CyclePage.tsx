import { useQuery, useQueryClient } from "@tanstack/react-query";
import { encode } from "uqr";
import { useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import type { CycleDetail, CycleInfo } from "../../shared/api";
import { change, get } from "./api";
import { LoadError, Panel, useChapter } from "./ChairRoutes";
import { CycleFields } from "./CycleFields";
import { stateText } from "./Cycles";
import { FormEditor } from "./FormEditor";
import { Registrations } from "./Registrations";

const TABS = { people: "Registrations", form: "Form", share: "Share and dates" } as const;
type Tab = keyof typeof TABS;
// Warns a chair while there's still time to act.
const NEAR_CAP = 0.8;

// One cycle: who registered, the form, and the link to share.
export function CyclePage() {
  const { slug, timeZone } = useChapter();
  const cycleId = useParams().cycleId!;
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get("tab") === "form" ? "form" : params.get("tab") === "share" ? "share" : "people";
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
          {emails.sent >= emails.cap ? "Nobody else can register until tomorrow." : "Registration pauses at the limit."}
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

      {tab === "people" && <Registrations path={`${path}/pnms`} cycle={cycle} timeZone={timeZone} />}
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

const QR_PIXELS = 1024;

function Share({ cycle }: { cycle: CycleInfo }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [copied, setCopied] = useState(false);

  // Dark on white with a quiet edge, which every phone camera can read.
  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const { data, size } = encode(cycle.applyUrl, { ecc: "M", border: 4 });
    const cell = QR_PIXELS / size;
    context.fillStyle = "#fff";
    context.fillRect(0, 0, QR_PIXELS, QR_PIXELS);
    context.fillStyle = "#000";
    data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) context.fillRect(Math.floor(x * cell), Math.floor(y * cell), Math.ceil(cell), Math.ceil(cell));
      }),
    );
  }, [cycle.applyUrl]);

  return (
    <Panel title="Registration link">
      <div className="flex flex-wrap items-center gap-6">
        <canvas
          ref={canvas}
          width={QR_PIXELS}
          height={QR_PIXELS}
          className="size-44 rounded-xl"
          role="img"
          aria-label="QR code for the registration link"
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
