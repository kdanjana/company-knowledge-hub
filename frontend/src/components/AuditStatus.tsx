/** What is waiting for auditors, shared by the sidebar counts and the "audit running" chip in the top bar.
 * Only auditors load it (the endpoints are auditor-only). Pages call refresh() after a decision. */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../auth";
import type { AuditRun } from "../types";

interface AuditStatus {
  openFindings: number | null; // null = not loaded (or not an auditor)
  awaitingApproval: number | null;
  activeRun: AuditRun | null; // queued or running
  refresh: () => void;
}

const EMPTY: AuditStatus = { openFindings: null, awaitingApproval: null, activeRun: null, refresh: () => {} };
const AuditStatusContext = createContext<AuditStatus>(EMPTY);

const SLOW_MS = 30000; // nothing running
const FAST_MS = 3000; // an audit is queued or running

export function AuditStatusProvider({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  const isAuditor = me?.role === "auditor";
  const [state, setState] = useState<Omit<AuditStatus, "refresh">>(EMPTY);

  const refresh = useCallback(() => {
    if (!isAuditor) return;
    // Each call on its own: one failing endpoint must not hide the others' counts.
    api
      .runs()
      .then((runs) =>
        setState((s) => ({ ...s, activeRun: runs.find((r) => r.status === "queued" || r.status === "running") ?? null })),
      )
      .catch(() => {});
    api
      .findings({ status: "open" }) // default: the latest finished run
      .then((list) => setState((s) => ({ ...s, openFindings: list.length })))
      .catch(() => {});
    api
      .kbDocuments()
      .then((docs) => setState((s) => ({ ...s, awaitingApproval: docs.filter((d) => d.state === "awaiting_approval").length })))
      .catch(() => {});
  }, [isAuditor]);

  useEffect(refresh, [refresh]);

  const running = state.activeRun !== null;
  useEffect(() => {
    if (!isAuditor) return;
    const timer = setInterval(() => {
      if (!document.hidden) refresh();
    }, running ? FAST_MS : SLOW_MS);
    return () => clearInterval(timer);
  }, [isAuditor, running, refresh]);

  // When a run finishes, the counts change: load them once more.
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) refresh();
    wasRunning.current = running;
  }, [running, refresh]);

  return <AuditStatusContext.Provider value={{ ...state, refresh }}>{children}</AuditStatusContext.Provider>;
}

export function useAuditStatus(): AuditStatus {
  return useContext(AuditStatusContext);
}

/** "Audit running · 62%" in the top bar while a run is queued or running. */
export function RunChip() {
  const { activeRun } = useAuditStatus();
  if (!activeRun) return null;
  const { pairs_done = 0, pairs_total = 0, stage } = activeRun.progress;
  const percent = pairs_total ? Math.round((pairs_done / pairs_total) * 100) : null;
  const label = activeRun.status === "queued" ? "Audit queued" : `Audit running${percent !== null ? ` · ${percent}%` : ""}`;
  return (
    <Link
      to="/runs"
      className="inline-flex items-center gap-2 rounded-full bg-primary-soft px-3 py-1 text-xs font-medium text-primary hover:bg-primary/15"
      title={stage ? `Stage: ${stage}` : undefined}
    >
      <span className="relative flex size-2" aria-hidden="true">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-primary opacity-60" />
        <span className="relative inline-flex size-2 rounded-full bg-primary" />
      </span>
      {label}
    </Link>
  );
}
