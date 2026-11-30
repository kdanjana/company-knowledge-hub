import type { DocumentState } from "../types";

/** A document's life-cycle state, in words and the colour that always means the same thing (see index.css). */
export const DOC_STATE: Record<DocumentState, { label: string; style: string }> = {
  processing: { label: "Processing", style: "bg-primary-soft text-primary" },
  awaiting_audit: { label: "Awaiting audit", style: "bg-primary-soft text-primary" },
  live: { label: "Live", style: "bg-success-bg text-success" },
  awaiting_approval: { label: "Awaiting approval", style: "bg-warning-bg text-warning" },
  rejected: { label: "Rejected", style: "bg-held-bg text-held" },
  failed: { label: "Failed", style: "bg-error-bg text-error" },
};

export default function DocStateBadge({ state }: { state: DocumentState }) {
  const s = DOC_STATE[state] ?? { label: state, style: "bg-bg text-muted" };
  return <span className={`inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${s.style}`}>{s.label}</span>;
}
