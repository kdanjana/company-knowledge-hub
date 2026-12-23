/** Findings inbox: the list on the left, the selected finding on the right.
 * Keys: J / K = next / previous finding; A / B (or R for a duplicate), N, I = decide, then go to the next open one.
 * The selected finding is in the address (?f=<id>), so it can be linked to. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useAuditStatus } from "../components/AuditStatus";
import ErrorBox from "../components/ErrorBox";
import { choiceForKey } from "../components/FeedbackButtons";
import FindingDetailView from "../components/FindingDetailView";
import Icon from "../components/Icon";
import type { AuditRun, FeedbackChoice, Finding, FindingDetail } from "../types";

const selectStyle = "rounded-md border border-input-border bg-surface px-2 py-1.5 text-sm";

type Chip = "open" | "all" | "contradiction" | "duplicate" | "decided";
const CHIPS: { key: Chip; label: string; test: (f: Finding) => boolean }[] = [
  { key: "open", label: "Waiting for you", test: (f) => f.status === "open" },
  { key: "all", label: "All", test: () => true },
  { key: "contradiction", label: "Contradictions", test: (f) => f.kind === "contradiction" },
  { key: "duplicate", label: "Duplicates", test: (f) => f.kind === "duplicate" },
  { key: "decided", label: "Decided", test: (f) => f.status !== "open" },
];

const SEVERITY_DOT = { high: "bg-error", medium: "bg-warning", info: "bg-primary" };

const isWide = () => window.matchMedia("(min-width: 1024px)").matches;

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName));
}

function ListItem({ finding, selected, onSelect }: { finding: Finding; selected: boolean; onSelect: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const waiting = finding.status === "open";
  const held = finding.new_side !== "" && !finding.winner;
  return (
    <li>
      <button
        ref={ref}
        type="button"
        onClick={onSelect}
        aria-current={selected ? "true" : undefined}
        className={`w-full border-l-2 px-4 py-3 text-left ${
          selected ? "border-primary bg-primary-soft" : "border-transparent hover:bg-bg"
        }`}
      >
        <div className="flex items-center gap-2">
          <span className={`size-2 shrink-0 rounded-full ${SEVERITY_DOT[finding.severity] ?? "bg-muted"}`} aria-hidden="true" />
          <span className={`min-w-0 flex-1 truncate text-sm ${waiting ? "font-semibold text-text" : "text-muted"}`}>
            {finding.topic || "(no topic)"}
          </span>
          {!waiting && <Icon name="check" size={14} className="text-success" />}
        </div>
        <p className="mt-1 truncate pl-4 text-xs text-muted">
          <span className="sr-only">Severity {finding.severity}. </span>
          {finding.kind === "contradiction" ? "Contradiction" : "Duplicate"}
          {held && " · new text held"}
          {waiting ? " · waiting" : ` · ${finding.status}`}
        </p>
      </button>
    </li>
  );
}

export default function FindingsPage() {
  const { refresh } = useAuditStatus();
  const [params, setParams] = useSearchParams();
  const selectedId = Number(params.get("f")) || null;

  const [runs, setRuns] = useState<AuditRun[]>([]);
  const [run, setRun] = useState("");
  const [severity, setSeverity] = useState("");
  const [chip, setChip] = useState<Chip>("open");
  const [findings, setFindings] = useState<Finding[]>([]);
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<FindingDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const select = useCallback(
    (id: number | null) =>
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          if (id) next.set("f", String(id));
          else next.delete("f");
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );

  useEffect(() => {
    api
      .runs()
      .then((all) => {
        const done = all.filter((r) => r.status === "done");
        setRuns(done);
        if (done.length > 0) setRun(String(done[0].id));
        else setLoading(false);
      })
      .catch((e: Error) => {
        setError(e.message);
        setLoading(false);
      });
  }, []);

  // All findings of the run are loaded once; chips and severity filter on the page (also gives the counts).
  useEffect(() => {
    if (!run) return;
    setLoading(true);
    api
      .findings({ run })
      .then((data) => {
        setFindings(data);
        setError("");
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, [run]);

  const bySeverity = useMemo(() => findings.filter((f) => !severity || f.severity === severity), [findings, severity]);
  const chipTest = CHIPS.find((c) => c.key === chip)!.test;
  // A finding decided a moment ago stays in the "Waiting for you" list until the filter changes,
  // so the list does not jump under the reviewer's eyes.
  const [keep, setKeep] = useState<Set<number>>(new Set());
  useEffect(() => {
    setKeep(new Set());
  }, [chip, severity, run]);
  const shown = useMemo(() => bySeverity.filter((f) => chipTest(f) || keep.has(f.id)), [bySeverity, chipTest, keep]);

  // On wide screens, open the first finding when nothing is selected.
  useEffect(() => {
    if (!loading && !selectedId && shown.length > 0 && isWide()) select(shown[0].id);
  }, [loading, selectedId, shown, select]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let current = true; // ignore the answer if another finding was selected meanwhile
    setDetail((d) => (d?.id === selectedId ? d : null));
    api
      .finding(selectedId)
      .then((d) => current && setDetail(d))
      .catch((e: Error) => current && setError(e.message));
    return () => {
      current = false;
    };
  }, [selectedId]);

  const index = shown.findIndex((f) => f.id === selectedId);

  const move = useCallback(
    (step: 1 | -1) => {
      if (shown.length === 0) return;
      const next = index < 0 ? 0 : Math.min(shown.length - 1, Math.max(0, index + step));
      select(shown[next].id);
    },
    [shown, index, select],
  );

  const decide = useCallback(
    async (choice: FeedbackChoice) => {
      if (!detail || busy) return;
      setBusy(true);
      try {
        const updated = await api.feedback(detail.id, choice);
        setFindings((list) => list.map((f) => (f.id === updated.id ? updated : f)));
        setDetail((d) => (d && d.id === updated.id ? { ...d, status: updated.status, winner: updated.winner } : d));
        setKeep((k) => new Set(k).add(updated.id));
        refresh();
        // Go to the next finding that still waits (after this one, then from the top).
        const after = [...shown.slice(index + 1), ...shown.slice(0, Math.max(index, 0))];
        const next = after.find((f) => f.status === "open" && f.id !== updated.id);
        if (next) select(next.id);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [detail, busy, shown, index, refresh, select],
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      const key = e.key.toLowerCase();
      if (key === "j") move(1);
      else if (key === "k") move(-1);
      else if (detail) {
        const choice = choiceForKey(key, detail.kind);
        if (!choice) return;
        decide(choice);
      } else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [move, decide, detail]);

  const decided = findings.filter((f) => f.status !== "open").length;
  const progress = findings.length ? Math.round((decided / findings.length) * 100) : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-text">Findings</h1>
          <p className="mt-1 text-sm text-muted">Places where two documents give different answers. Pick which one is right.</p>
        </div>
        {findings.length > 0 && (
          <div className="w-full max-w-xs">
            <div className="flex justify-between text-xs text-muted">
              <span>
                {decided} of {findings.length} reviewed
              </span>
              <span>{progress}%</span>
            </div>
            <div
              className="mt-1 h-2 overflow-hidden rounded-full bg-border"
              role="progressbar"
              aria-valuenow={progress}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Findings reviewed"
            >
              <div className="h-full rounded-full bg-success" style={{ width: `${progress}%` }} />
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
          {CHIPS.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => setChip(c.key)}
              aria-pressed={chip === c.key}
              className={`rounded-full border px-3 py-1 text-sm font-medium ${
                chip === c.key ? "border-text bg-text text-white" : "border-border bg-surface text-text hover:bg-bg"
              }`}
            >
              {c.label} <span className="tabular-nums opacity-70">{bySeverity.filter(c.test).length}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {/* <label>
            <span className="sr-only">Run</span>
            <select
              className={selectStyle}
              value={run}
              onChange={(e) => {
                setRun(e.target.value);
                select(null); // the selected finding belongs to the other run
              }}
            >
              {runs.map((r) => (
                <option key={r.id} value={r.id}>
                  Run {r.id}
                </option>
              ))}
            </select>
          </label> */}
          {/* <label>
            <span className="sr-only">Severity</span>
            <select className={selectStyle} value={severity} onChange={(e) => setSeverity(e.target.value)}>
              <option value="">All severities</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="info">Info</option>
            </select>
          </label> */}
        </div>
      </div>

      {error && <ErrorBox message={error} />}
      {loading && <p className="text-sm text-muted">Loading…</p>}
      {!loading && runs.length === 0 && !error && (
        <p className="text-sm text-muted">No finished runs yet. Start one on the Runs page.</p>
      )}

      {!loading && runs.length > 0 && (
        <div className="grid gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
          <section
            aria-label="Findings list"
            className={`overflow-hidden rounded-xl border border-border bg-surface lg:sticky lg:top-20 lg:max-h-[calc(100vh-6.5rem)] lg:self-start lg:overflow-y-auto ${
              selectedId ? "hidden lg:block" : ""
            }`}
          >
            {shown.length === 0 ? (
              <p className="px-4 py-6 text-sm text-muted">
                {chip === "open" ? "Nothing waiting. Every finding has a decision." : "No findings match these filters."}
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {shown.map((f) => (
                  <ListItem key={f.id} finding={f} selected={f.id === selectedId} onSelect={() => select(f.id)} />
                ))}
              </ul>
            )}
            {/* <p className="hidden border-t border-border px-4 py-2 text-xs text-muted lg:block">
              <kbd>J</kbd> / <kbd>K</kbd> next / previous · decide with the keys on the buttons
            </p> */}
          </section>

          <section aria-label="Selected finding" className={selectedId ? "" : "hidden lg:block"}>
            <button
              type="button"
              onClick={() => select(null)}
              className="mb-3 inline-flex items-center gap-1 rounded-md text-sm text-primary hover:underline lg:hidden"
            >
              <Icon name="arrowLeft" size={16} /> Back to the list
            </button>
            {!selectedId && (
              <p className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted">
                Choose a finding on the left.
              </p>
            )}
            {selectedId && !detail && <p className="text-sm text-muted">Loading…</p>}
            {detail && <FindingDetailView finding={detail} onSend={decide} busy={busy} shortcuts />}
          </section>
        </div>
      )}
    </div>
  );
}
