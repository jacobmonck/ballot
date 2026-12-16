import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { CycleDetail, CycleInfo } from "../../shared/api";
import { formatZoned } from "../../shared/time";
import { change, get } from "./api";
import { LoadError, Panel, useChapter } from "./ChairRoutes";
import { CycleFields } from "./CycleFields";

export function stateText({ state, opensAt, deadlineAt }: CycleInfo, timeZone: string): string {
  if (state === "upcoming") return `Opens ${formatZoned(opensAt, timeZone)}`;
  return `${state === "open" ? "Open until" : "Closed"} ${formatZoned(deadlineAt, timeZone)}`;
}

// The chapter's home: its recruitment cycles, newest first.
export function Cycles() {
  const { slug, timeZone } = useChapter();
  const navigate = useNavigate();
  const client = useQueryClient();
  const path = `/api/chapters/${slug}/cycles`;
  const { data: cycles, error } = useQuery({ queryKey: ["cycles", slug], queryFn: () => get<CycleInfo[]>(path) });
  const [adding, setAdding] = useState(false);

  if (error && !cycles) return <LoadError error={error} />;
  if (!cycles) return <p className="text-chalk">Loading</p>;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-display">Recruitment</h1>
        {cycles.length > 0 && !adding && (
          <button type="button" className="btn btn-secondary" onClick={() => setAdding(true)}>
            New cycle
          </button>
        )}
      </div>

      {(adding || cycles.length === 0) && (
        <Panel title={cycles.length === 0 ? "Start your first cycle" : "New cycle"}>
          <CycleFields
            timeZone={timeZone}
            action="Create cycle"
            onSave={async (input) => {
              const { cycle } = await change<CycleDetail>("POST", path, input);
              await client.invalidateQueries({ queryKey: ["cycles", slug] });
              navigate(`/c/${slug}/cycles/${cycle.id}?tab=form`);
            }}
          />
        </Panel>
      )}

      {cycles.map((cycle) => (
        <Link
          key={cycle.id}
          to={`/c/${slug}/cycles/${cycle.id}`}
          className="panel flex items-center justify-between gap-4 p-5 transition-colors hover:bg-ivory/10"
        >
          <span className="min-w-0">
            <span className="type-title block truncate">{cycle.name}</span>
            <span className="text-chalk">{stateText(cycle, timeZone)}</span>
          </span>
          <span className="shrink-0 text-right">
            <span className="type-title block tabular-nums">{cycle.registered}</span>
            <span className="type-caption text-chalk">registered</span>
          </span>
        </Link>
      ))}
    </div>
  );
}
