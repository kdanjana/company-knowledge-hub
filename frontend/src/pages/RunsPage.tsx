import { Fragment, useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useAuditStatus } from "../components/AuditStatus";
import Badge from "../components/Badge";
import ErrorBox from "../components/ErrorBox";
import type { AuditRun } from "../types";

function formatTime(value: string | null): string {
  return value ? new Date(value).toLocaleString() : "—";
}

function duration(run: AuditRun): string {
  if (!run.started_at) return "—";
  const end = run.finished_at ? new Date(run.finished_at) : new Date();
  const seconds = Math.max(0, Math.round((end.getTime() - new Date(run.started_at).getTime()) / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

const n = (run: AuditRun, key: string) => run.totals[key] ?? 0;

/** Where the candidate pairs went: cheapest step first. One colour (primary): the bars show size, not categories. */
const FUNNEL: { key: string; label: string; hint: string }[] = [
  { key: "candidates", label: "Candidate pairs", hint: "similar passages from the vector search" },
  { key: "skipped_by_feedback", label: "Reviewer decision reused", hint: "decided earlier by an auditor, no LLM call" },
  { key: "decided_by_rule", label: "Decided by a rule", hint: "e.g. identical text, no LLM call" },
  { key: "from_cache", label: "Verdict from cache", hint: "same pair judged before, no LLM call" },
  { key: "judged", label: "LLM judge", hint: "one model call each" },
  { key: "investigated", label: "Investigator agent", hint: "'unsure' pairs only, several calls each" },
  { key: "findings", label: "Findings", hint: "contradictions and duplicates reported" },
];

function Funnel({ run }: { run: AuditRun }) {
  const total = Math.max(1, ...FUNNEL.map((f) => n(run, f.key)));
  return (
    <div>
      <h3 className="mb-3 text-sm font-semibold">Where the pairs went</h3>
      <ul className="space-y-2.5">
        {FUNNEL.map((f) => {
          const value = n(run, f.key);
          const share = value / total;
          return (
            <li
              key={f.key}
              className="grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)_3rem] items-center gap-3 text-sm"
              title={`${f.label}: ${value} (${Math.round(share * 100)}% of ${total}) · ${f.hint}`}
            >
              <span className="truncate text-text">{f.label}</span>
              <span className="h-2.5 rounded-full bg-bg">
                <span
                  className="block h-full rounded-full bg-primary"
                  style={{ width: value > 0 ? `max(4px, ${share * 100}%)` : 0 }}
                />
              </span>
              <span className="text-right tabular-nums text-text">{value}</span>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 text-xs text-muted">
        {n(run, "input_tokens").toLocaleString()} input / {n(run, "output_tokens").toLocaleString()} output tokens · $
        {n(run, "cost_usd").toFixed(4)}
      </p>
    </div>
  );
}

function Coverage({ run }: { run: AuditRun }) {
  // What this audit did and did NOT check, so nothing is cut silently.
  const rows: [string, number, boolean?][] = [
    ["New documents", n(run, "new_documents")],
    ["Chunks", n(run, "chunks")],
    ["Pairs found", n(run, "pairs_found")],
    ["Cut by the pair limit", n(run, "pairs_cut_by_cap"), n(run, "pairs_cut_by_cap") > 0],
    ["Skipped, no shared audience", n(run, "pairs_skipped_no_shared_audience")],
    ["Re-checked open findings", n(run, "pairs_rechecked")],
    ["Resolver answers from cache", n(run, "resolver_from_cache")],
  ];
  return (
    <div>
      <h3 className="mb-3 text-sm font-semibold">Coverage</h3>
      <dl className="space-y-1.5 text-sm">
        {rows.map(([label, value, warn]) => (
          <div key={label} className="flex justify-between gap-3">
            <dt className={warn ? "font-medium text-warning" : "text-muted"}>
              {warn && "⚠ "}
              {label}
            </dt>
            <dd className={`tabular-nums ${warn ? "font-medium text-warning" : ""}`}>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function ActiveRun({ run }: { run: AuditRun }) {
  const { pairs_done = 0, pairs_total = 0, stage } = run.progress;
  const percent = pairs_total ? Math.round((pairs_done / pairs_total) * 100) : 0;
  return (
    <section className="rounded-xl border border-primary/30 bg-primary-soft/40 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="font-semibold">Run {run.id}</h2>
          <Badge value={run.status} />
        </div>
        <span className="text-sm text-muted">
          {run.status === "queued" ? "Waiting for the worker…" : `Started ${formatTime(run.started_at)} · ${duration(run)}`}
        </span>
      </div>
      {run.status === "running" && (
        <>
          <div className="mt-3 flex justify-between text-sm">
            <span className="text-text">{stage ?? "starting"}</span>
            <span className="tabular-nums text-muted">
              {pairs_total ? `${pairs_done} / ${pairs_total} pairs · ${percent}%` : ""}
            </span>
          </div>
          <div
            className="mt-1.5 h-2 overflow-hidden rounded-full bg-surface"
            role="progressbar"
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Audit progress"
          >
            <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${percent}%` }} />
          </div>
          <p className="mt-2 text-xs text-muted">
            {n(run, "findings")} findings so far · ${n(run, "cost_usd").toFixed(4)}
          </p>
        </>
      )}
    </section>
  );
}

export default function RunsPage() {
  const { refresh } = useAuditStatus();
  const [runs, setRuns] = useState<AuditRun[]>([]);
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const [open, setOpen] = useState<number | null>(null);

  const load = useCallback(() => {
    api
      .runs()
      .then((data) => {
        setRuns(data);
        setError("");
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(load, [load]);

  // While a run is queued or running, refresh every 3 seconds to show progress.
  const activeRun = runs.find((r) => r.status === "queued" || r.status === "running");
  const active = !!activeRun;
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [active, load]);

  async function start() {
    setStarting(true);
    try {
      await api.startRun();
      load();
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-text">Audit runs</h1>
          <p className="mt-1 text-sm text-muted">
            Runs are processed by the background worker. Keep it running:{" "}
            <code className="rounded border border-border bg-surface px-1 text-text">python manage.py run_worker</code>
          </p>
        </div>
        <button
          type="button"
          onClick={start}
          disabled={starting || active}
          className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-hover disabled:opacity-50"
        >
          {active ? "Run in progress…" : "Start new audit"}
        </button>
      </div>

      {error && <ErrorBox message={error} />}
      {activeRun && <ActiveRun run={activeRun} />}

      <div className="overflow-x-auto rounded-xl border border-border bg-surface">
        <table className="w-full text-left text-sm">
          <thead className="bg-bg text-xs uppercase text-muted">
            <tr>
              <th className="px-4 py-2.5">Run</th>
              <th className="px-4 py-2.5">Status</th>
              <th className="px-4 py-2.5 text-right">Findings</th>
              <th className="px-4 py-2.5 text-right">Cost $</th>
              <th className="px-4 py-2.5">Started</th>
              <th className="px-4 py-2.5">Duration</th>
              <th className="px-4 py-2.5">Model</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody>
            {runs.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-6 text-muted">
                  No runs yet.
                </td>
              </tr>
            )}
            {runs.map((r) => (
              <Fragment key={r.id}>
                <tr className="border-t border-border align-top">
                  <td className="px-4 py-3 font-medium">{r.id}</td>
                  <td className="px-4 py-3">
                    <Badge value={r.status} />
                    {r.status === "failed" && (
                      <p className="mt-1 max-w-xs whitespace-pre-wrap text-xs text-error">{r.error.split("\n")[0]}</p>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <span className="tabular-nums">{n(r, "findings")}</span>
                    {n(r, "findings_fixed") > 0 && <p className="text-xs text-success">{n(r, "findings_fixed")} fixed since last</p>}
                    {n(r, "decisions_reused") > 0 && (
                      <p className="text-xs text-muted">{n(r, "decisions_reused")} with an earlier decision</p>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">{n(r, "cost_usd").toFixed(4)}</td>
                  <td className="px-4 py-3 whitespace-nowrap">{formatTime(r.started_at)}</td>
                  <td className="px-4 py-3 whitespace-nowrap">{duration(r)}</td>
                  <td className="px-4 py-3 font-mono text-xs text-muted">{r.model_id || "—"}</td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => setOpen(open === r.id ? null : r.id)}
                      aria-expanded={open === r.id}
                      className="whitespace-nowrap rounded-md text-primary hover:underline"
                    >
                      {open === r.id ? "Hide" : "Details"}
                    </button>
                  </td>
                </tr>
                {open === r.id && (
                  <tr className="bg-bg/60">
                    <td colSpan={8} className="px-4 py-5">
                      <div className="grid gap-8 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                        <Funnel run={r} />
                        <Coverage run={r} />
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
