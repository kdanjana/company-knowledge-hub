/** Visual pieces shared by the Findings list and the Finding details page, so both look the same. */
import type { DiffPart } from "../diffWords";
import type { Finding, Severity } from "../types";

export const pill = "inline-block rounded-full px-2.5 py-0.5 text-xs font-medium";

const SEVERITY: Record<Severity, { label: string; style: string }> = {
  high: { label: "High", style: "bg-error-bg text-error" },
  medium: { label: "Medium", style: "bg-warning-bg text-warning" },
  info: { label: "Info", style: "bg-primary-soft text-primary" },
};

/** The side the audit suggests as the truth. Only contradictions have one. */
export function suggestedSide(finding: Finding): "a" | "b" | "" {
  return finding.kind === "contradiction" ? finding.suggested_truth : "";
}

export function kindSubtitle(kind: Finding["kind"]): string {
  return kind === "contradiction" ? "Two documents give different answers" : "Two documents say the same thing";
}

export function KindIcon({ kind }: { kind: Finding["kind"] }) {
  const duplicate = kind === "duplicate";
  return (
    <span
      className={`flex size-9 shrink-0 items-center justify-center rounded-lg ${
        duplicate ? "bg-duplicate-bg text-duplicate" : "bg-conflict-soft text-conflict"
      }`}
      aria-hidden="true"
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        {duplicate ? (
          <>
            <rect x="8" y="8" width="12" height="12" rx="2" />
            <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
          </>
        ) : (
          <>
            <path d="M8 20V4M5 7l3-3 3 3" />
            <path d="M16 4v16M13 17l3 3 3-3" />
          </>
        )}
      </svg>
    </span>
  );
}

/** Severity pill + "Waiting for you" / "Decided" pill. */
export function FindingPills({ finding }: { finding: Finding }) {
  const severity = SEVERITY[finding.severity];
  const waiting = finding.status === "open";
  return (
    <>
      {severity && <span className={`${pill} ${severity.style}`}>{severity.label}</span>}
      <span className={`${pill} ${waiting ? "bg-warning-bg text-warning" : "bg-success-bg text-success"}`}>
        {waiting ? "Waiting for you" : "Decided"}
      </span>
    </>
  );
}

export interface SideTone {
  box: string;
  accent: string;
  label: string;
  underline: string;
}

/** Suggested side: cyan + teal border. Other side: orange. No suggestion (or a duplicate): plain white. */
export function sideTone(finding: Finding, side: "a" | "b"): SideTone {
  const suggested = suggestedSide(finding);
  if (!suggested) {
    return { box: "border border-border bg-surface", accent: "text-text", label: "text-muted", underline: "decoration-muted" };
  }
  if (suggested === side) {
    return { box: "border-2 border-primary bg-suggest-bg", accent: "text-primary", label: "text-primary", underline: "decoration-primary" };
  }
  return { box: "border border-conflict-border bg-conflict-bg", accent: "text-conflict", label: "text-conflict", underline: "decoration-conflict" };
}

/** Top line of a side box: "A · file.md" and the "Suggested" / "Chosen by auditor" pill. */
export function SideLabel({ finding, side, path }: { finding: Finding; side: "a" | "b"; path: string }) {
  const tone = sideTone(finding, side);
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <p className={`font-mono text-xs ${tone.label}`}>
        {side.toUpperCase()} · {path}
      </p>
      {finding.winner === side ? (
        <span className={`${pill} bg-success-bg text-success`}>Chosen by auditor</span>
      ) : (
        suggestedSide(finding) === side && <span className={`${pill} bg-success-bg text-success`}>Suggested</span>
      )}
    </div>
  );
}

export function NewTextNote({ finding, side }: { finding: Finding; side: "a" | "b" }) {
  const isNew = finding.new_side === side || finding.new_side === "both";
  if (!isNew || finding.winner) return null;
  return <p className="mt-2 text-xs font-medium text-warning">New text: not used in chat until you decide</p>;
}

export function VsCircle() {
  return (
    <span
      className="flex size-9 items-center justify-center self-center justify-self-center rounded-full bg-bg text-xs font-semibold text-muted"
      aria-hidden="true"
    >
      vs
    </span>
  );
}

// Differing words longer than this are not shown as the big value; the quote is shown larger instead.
const BIG_VALUE_MAX = 30;

export function bigValue(parts: DiffPart[]): string {
  const value = parts
    .filter((p) => p.changed)
    .map((p) => p.text.trim())
    .join(" … ");
  return value.length <= BIG_VALUE_MAX ? value : "";
}

/** "We suggest B: <reason>". `showRule` (details page) also shows which rule decided, or why nothing was suggested. */
export function SuggestionLine({ finding, showRule = false }: { finding: Finding; showRule?: boolean }) {
  const suggested = suggestedSide(finding);
  if (!suggested) {
    let text = "The same information is in both documents.";
    if (finding.kind === "contradiction") {
      text = showRule && finding.resolution_reason ? `No suggestion: ${finding.resolution_reason}` : "No suggestion: pick the right one.";
    }
    return <p className="text-sm text-muted">{text}</p>;
  }
  return (
    <p className="flex items-start gap-2 text-sm text-success">
      <svg className="mt-0.5 shrink-0" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <path d="M8 12l3 3 5-6" />
      </svg>
      <span>
        We suggest <b>{suggested.toUpperCase()}</b>
        {finding.resolution_reason ? `: ${finding.resolution_reason}` : "."}
        {showRule && finding.resolution_rule && <span className="ml-1 text-muted">(rule: {finding.resolution_rule})</span>}
      </span>
    </p>
  );
}
