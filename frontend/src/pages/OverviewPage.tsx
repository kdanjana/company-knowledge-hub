/** Auditor home: what is waiting, and how the last audit went. Built only from existing endpoints. */
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import Badge from "../components/Badge";
import ErrorBox from "../components/ErrorBox";
import { KindIcon, pill } from "../components/FindingParts";
import type { AuditRun, EvalResult, Finding, ManagedDocument } from "../types";

interface Data {
  runs: AuditRun[];
  findings: Finding[]; // latest finished run
  docs: ManagedDocument[];
  evals: EvalResult[];
}

const SEVERITY_ORDER = ["high", "medium", "info"] as const;
const SEVERITY_STYLE = { high: "bg-error-bg text-error", medium: "bg-warning-bg text-warning", info: "bg-primary-soft text-primary" };

function Tile({ label, value, sub, to }: { label: string; value: ReactNode; sub?: ReactNode; to: string }) {
  return (
    <Link to={to} className="block rounded-xl border border-border bg-surface p-4 hover:border-primary/40 hover:shadow-sm">
      <p className="text-sm text-muted">{label}</p>
      <p className="mt-1 text-3xl font-semibold tabular-nums text-text">{value}</p>
      {sub && <div className="mt-2 text-xs text-muted">{sub}</div>}
    </Link>
  );
}

const EVAL_METRICS: [string, string][] = [
  ["Recall", "recall"],
  ["Precision", "precision"],
  ["Trap false alarms", "trap_false_alarm_rate"],
  ["Resolver accuracy", "resolver_accuracy"],
];

const percent = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${Math.round(v * 100)}%`);

export default function OverviewPage() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    Promise.all([api.runs(), api.findings({}), api.kbDocuments(), api.evaluations()])
      .then(([runs, findings, docs, evals]) => setData({ runs, findings, docs, evals }))
      .catch((e: Error) => setError(e.message));
  }, []);

  if (error) return <ErrorBox message={error} />;
  if (!data) return <p className="text-sm text-muted">Loading…</p>;

  const open = data.findings.filter((f) => f.status === "open");
  const bySeverity = SEVERITY_ORDER.map((s) => ({ severity: s, count: open.filter((f) => f.severity === s).length }));
  // New texts from uploads that the chat does not use until an auditor decides.
  const held = open.filter((f) => f.new_side !== "" && !f.winner);
  const approvals = data.docs.filter((d) => d.state === "awaiting_approval");
  const lastRun = data.runs[0];
  const lastDone = data.runs.find((r) => r.status === "done");
  const latestEval = data.evals[0];
  const top = open.slice(0, 6); // the API sorts by severity

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-text">Overview</h1>
        <p className="mt-1 text-sm text-muted">
          {lastDone ? `Based on audit run ${lastDone.id}.` : "No finished audit yet. Start one on the Runs page."}
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Tile
          label="Open findings"
          value={open.length}
          to="/findings"
          sub={
            <div className="flex flex-wrap gap-1.5">
              {bySeverity.map(({ severity, count }) => (
                <span key={severity} className={`${pill} ${SEVERITY_STYLE[severity]}`}>
                  {count} {severity}
                </span>
              ))}
            </div>
          }
        />
        <Tile
          label="New texts held"
          value={held.length}
          to="/findings"
          sub="Uploaded sections the chat does not use until you decide."
        />
        <Tile
          label="Versions awaiting approval"
          value={approvals.length}
          to="/documents"
          sub={approvals.length ? approvals.map((d) => d.title).slice(0, 2).join(", ") : "Nothing waiting."}
        />
        <Tile
          label="Last audit"
          value={lastRun ? `#${lastRun.id}` : "—"}
          to="/runs"
          sub={
            lastRun ? (
              <span className="flex flex-wrap items-center gap-2">
                <Badge value={lastRun.status} />
                {lastRun.totals.findings ?? 0} findings · ${(lastRun.totals.cost_usd ?? 0).toFixed(4)}
              </span>
            ) : (
              "No runs yet."
            )
          }
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section className="rounded-xl border border-border bg-surface">
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <h2 className="font-semibold">Waiting for you</h2>
            <Link to="/findings" className="text-sm font-medium text-primary hover:underline">
              Open findings →
            </Link>
          </div>
          {top.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted">Nothing open. Every finding of the last audit has a decision.</p>
          ) : (
            <ul className="divide-y divide-border">
              {top.map((f) => (
                <li key={f.id}>
                  <Link to={`/findings?f=${f.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-bg">
                    <KindIcon kind={f.kind} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{f.topic || "(no topic)"}</p>
                      <p className="truncate font-mono text-xs text-muted">
                        {f.doc_a_path} ↔ {f.doc_b_path}
                      </p>
                    </div>
                    <span className={`${pill} ${SEVERITY_STYLE[f.severity] ?? ""}`}>{f.severity}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-xl border border-border bg-surface">
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <h2 className="font-semibold">Latest evaluation</h2>
            <Link to="/evaluation" className="text-sm font-medium text-primary hover:underline">
              Details →
            </Link>
          </div>
          {latestEval ? (
            <dl className="grid grid-cols-2 gap-4 p-4 text-sm">
              {EVAL_METRICS.map(([label, key]) => (
                <div key={key}>
                  <dt className="text-muted">{label}</dt>
                  <dd className="text-2xl font-semibold tabular-nums">{percent(latestEval.metrics[key])}</dd>
                </div>
              ))}
              <p className="col-span-2 text-xs text-muted">Run {latestEval.run}, compared with the answer key.</p>
            </dl>
          ) : (
            <p className="px-4 py-6 text-sm text-muted">No evaluation yet.</p>
          )}
        </section>
      </div>
    </div>
  );
}
