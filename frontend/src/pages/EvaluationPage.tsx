import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import ErrorBox from "../components/ErrorBox";
import type { EvalResult } from "../types";

const PERCENT_KEYS = ["candidate_recall", "recall", "precision", "trap_false_alarm_rate", "resolver_accuracy"];
// For these, a smaller number is better (a drop is shown as an improvement).
const LOWER_IS_BETTER = ["trap_false_alarm_rate", "unexpected_findings", "cost_usd", "duration_seconds"];

const COLUMNS: { key: string; label: string; hint?: string }[] = [
  { key: "candidate_recall", label: "Candidate recall", hint: "planted pairs that reached the judge" },
  { key: "recall", label: "Recall", hint: "planted conflicts that became findings" },
  { key: "precision", label: "Precision", hint: "findings that were correct" },
  { key: "trap_false_alarm_rate", label: "Trap false alarms", hint: "look-alike traps wrongly reported" },
  { key: "resolver_accuracy", label: "Resolver accuracy", hint: "right source of truth suggested" },
  { key: "unexpected_findings", label: "Unexpected findings" },
  { key: "cost_usd", label: "Cost $" },
  { key: "duration_seconds", label: "Time (s)" },
];
const TILE_KEYS = ["recall", "precision", "trap_false_alarm_rate", "resolver_accuracy", "candidate_recall", "cost_usd"];

function formatMetric(key: string, value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (PERCENT_KEYS.includes(key)) return `${Math.round(value * 100)}%`;
  if (key === "cost_usd") return value.toFixed(4);
  return String(value);
}

/** "▲ 5 pts" / "▼ $0.0012" etc. compared with the previous evaluation; colour AND arrow say better or worse. */
function Delta({ k, now, before }: { k: string; now: number | null | undefined; before: number | null | undefined }) {
  if (now === null || now === undefined || before === null || before === undefined) return null;
  const diff = now - before;
  const isPercent = PERCENT_KEYS.includes(k);
  const shown = isPercent ? Math.round(diff * 100) : k === "cost_usd" ? Number(diff.toFixed(4)) : Number(diff.toFixed(1));
  if (shown === 0) return <span className="text-xs text-muted">no change</span>;
  const better = LOWER_IS_BETTER.includes(k) ? diff < 0 : diff > 0;
  const amount = isPercent ? `${Math.abs(shown)} pts` : k === "cost_usd" ? `$${Math.abs(shown).toFixed(4)}` : Math.abs(shown);
  return (
    <span className={`text-xs font-medium ${better ? "text-success" : "text-error"}`}>
      {diff > 0 ? "▲" : "▼"} {amount} <span className="font-normal text-muted">({better ? "better" : "worse"})</span>
    </span>
  );
}

const OUTCOME_STYLE: Record<string, string> = {
  found: "bg-success-bg text-success",
  correctly_ignored: "bg-success-bg text-success",
  missed_by_judge: "bg-error-bg text-error",
  missed_not_a_candidate: "bg-error-bg text-error",
  false_alarm: "bg-error-bg text-error",
  wrong_kind: "bg-warning-bg text-warning",
  unexpected_finding: "bg-warning-bg text-warning",
  setup_error: "bg-error-bg text-error",
};

export default function EvaluationPage() {
  const [results, setResults] = useState<EvalResult[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [outcome, setOutcome] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    api
      .evaluations()
      .then(setResults)
      .catch((e: Error) => setError(e.message));
  }, []);

  const latest = results[0];
  const previous = results[1];
  const current = results.find((r) => r.id === selected) ?? latest;

  const outcomes = useMemo(() => {
    const counts = new Map<string, number>();
    for (const d of current?.details ?? []) counts.set(d.outcome, (counts.get(d.outcome) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [current]);
  const details = (current?.details ?? []).filter((d) => !outcome || d.outcome === outcome);

  function pick(id: number) {
    setSelected(id);
    setOutcome("");
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-text">Evaluation</h1>
        <p className="mt-1 text-sm text-muted">
          Each run compared with the answer key (
          <code className="rounded border border-border bg-surface px-1 text-text">data/ground_truth.yaml</code>). Create one with{" "}
          <code className="rounded border border-border bg-surface px-1 text-text">python manage.py evaluate</code>.
        </p>
      </div>
      {error && <ErrorBox message={error} />}
      {!error && results.length === 0 && <p className="text-sm text-muted">No evaluations yet.</p>}

      {latest && (
        <section aria-label={`Latest evaluation, run ${latest.run}`}>
          <p className="mb-2 text-sm text-muted">
            Latest: run {latest.run}
            {previous ? `, compared with run ${previous.run}` : ""}
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
            {TILE_KEYS.map((key) => {
              const col = COLUMNS.find((c) => c.key === key)!;
              return (
                <div key={key} className="rounded-xl border border-border bg-surface p-4" title={col.hint}>
                  <p className="text-sm text-muted">{col.label}</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums">{formatMetric(key, latest.metrics[key])}</p>
                  <div className="mt-1 min-h-4">
                    <Delta k={key} now={latest.metrics[key]} before={previous?.metrics[key]} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {results.length > 0 && (
        <section>
          <h2 className="mb-2 font-semibold">All evaluations</h2>
          <div className="overflow-x-auto rounded-xl border border-border bg-surface">
            <table className="w-full text-left text-sm">
              <thead className="bg-bg text-xs uppercase text-muted">
                <tr>
                  <th className="px-3 py-2.5">Run</th>
                  {COLUMNS.map((c) => (
                    <th key={c.key} className="px-3 py-2.5 text-right" title={c.hint}>
                      {c.label}
                    </th>
                  ))}
                  <th className="px-3 py-2.5" />
                </tr>
              </thead>
              <tbody>
                {results.map((r) => (
                  <tr key={r.id} className={`border-t border-border ${current?.id === r.id ? "bg-primary-soft/50" : ""}`}>
                    <td className="px-3 py-2 font-medium">{r.run}</td>
                    {COLUMNS.map((c) => (
                      <td key={c.key} className="px-3 py-2 text-right tabular-nums">
                        {formatMetric(c.key, r.metrics[c.key])}
                      </td>
                    ))}
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        className="rounded-md text-primary hover:underline disabled:text-muted disabled:no-underline"
                        onClick={() => pick(r.id)}
                        disabled={current?.id === r.id}
                      >
                        {current?.id === r.id ? "Shown below" : "Details"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {current && (
        <section>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-semibold">Answer key items · run {current.run}</h2>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Outcome">
              <button
                type="button"
                aria-pressed={!outcome}
                onClick={() => setOutcome("")}
                className={`rounded-full border px-3 py-1 text-xs font-medium ${
                  !outcome ? "border-text bg-text text-white" : "border-border bg-surface hover:bg-bg"
                }`}
              >
                All {current.details.length}
              </button>
              {outcomes.map(([name, count]) => (
                <button
                  key={name}
                  type="button"
                  aria-pressed={outcome === name}
                  onClick={() => setOutcome(name)}
                  className={`rounded-full border px-3 py-1 text-xs font-medium ${
                    outcome === name ? "border-text bg-text text-white" : "border-border bg-surface hover:bg-bg"
                  }`}
                >
                  {name.replace(/_/g, " ")} {count}
                </button>
              ))}
            </div>
          </div>
          <div className="overflow-x-auto rounded-xl border border-border bg-surface">
            <table className="w-full text-left text-sm">
              <thead className="bg-bg text-xs uppercase text-muted">
                <tr>
                  <th className="px-3 py-2.5">ID</th>
                  <th className="px-3 py-2.5">Kind</th>
                  <th className="px-3 py-2.5">Topic</th>
                  <th className="px-3 py-2.5">Outcome</th>
                  <th className="px-3 py-2.5">Final label</th>
                  <th className="px-3 py-2.5">Note</th>
                </tr>
              </thead>
              <tbody>
                {details.map((d) => (
                  <tr key={d.id} className="border-t border-border align-top">
                    <td className="px-3 py-2 font-mono text-xs">{d.id}</td>
                    <td className="px-3 py-2">{d.kind}</td>
                    <td className="px-3 py-2">{d.topic}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          OUTCOME_STYLE[d.outcome] ?? "bg-bg text-muted"
                        }`}
                      >
                        {d.outcome.replace(/_/g, " ")}
                      </span>
                    </td>
                    <td className="px-3 py-2">{d.final_label ?? "—"}</td>
                    <td className="px-3 py-2 text-muted">
                      {d.note}
                      {d.resolver_correct === false && " Resolver picked the wrong source."}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
