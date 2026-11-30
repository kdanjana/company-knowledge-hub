/** One finding in full: both passages side by side, the decision buttons, why it was flagged,
 * and how the audit decided (step timeline + the investigator agent's steps, collapsed).
 * Used by the Findings inbox (right pane) and the /findings/:id page. */
import { diffWords, type DiffPart } from "../diffWords";
import type { ChunkInfo, FeedbackChoice, FindingDetail, VerdictInfo } from "../types";
import FeedbackButtons from "./FeedbackButtons";
import {
  FindingPills,
  KindIcon,
  NewTextNote,
  SideLabel,
  SuggestionLine,
  VsCircle,
  bigValue,
  kindSubtitle,
  pill,
  sideTone,
  suggestedSide,
} from "./FindingParts";
import Highlight from "./Highlight";
import Icon from "./Icon";

function Passage({
  finding,
  side,
  chunk,
  parts,
}: {
  finding: FindingDetail;
  side: "a" | "b";
  chunk: ChunkInfo | null;
  parts: DiffPart[];
}) {
  if (!chunk) {
    return (
      <div className="rounded-lg border border-border bg-surface p-4 text-sm text-muted">
        Passage {side.toUpperCase()} is no longer in the knowledge base (it changed after this run).
      </div>
    );
  }
  const doc = chunk.document;
  const tone = sideTone(finding, side);
  const value = bigValue(parts);
  const quote = side === "a" ? finding.quote_a : finding.quote_b;
  const owner = side === "a" ? finding.owner_a : finding.owner_b;
  const path = doc?.path ?? (side === "a" ? finding.doc_a_path : finding.doc_b_path);
  const details = [
    doc?.doc_type || "type ?",
    `v${doc?.version || "?"}`,
    doc?.effective_date ?? "no date",
    doc?.status || "status ?",
    `owner: ${owner || "unknown"}`,
    `section: ${chunk.heading_path || "(none)"}`,
  ];

  return (
    <div className={`h-full rounded-lg p-4 ${tone.box}`}>
      <SideLabel finding={finding} side={side} path={path} />
      <p className="mt-1 text-xs text-muted">{details.join(" · ")}</p>
      {value && <p className={`mt-3 text-[28px] font-bold leading-tight ${tone.accent}`}>{value}</p>}
      <p className="mt-3 max-h-72 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-text">
        <Highlight
          text={chunk.text}
          quote={quote}
          className={`bg-transparent font-semibold text-text underline decoration-2 underline-offset-4 ${tone.underline}`}
        />
      </p>
      <NewTextNote finding={finding} side={side} />
    </div>
  );
}

const STAGE_LABEL: Record<string, string> = {
  rule: "Rule",
  cache: "Cache (earlier verdict reused)",
  judge: "LLM judge",
  investigator: "Investigator agent",
};

function Step({ verdict, last }: { verdict: VerdictInfo; last: boolean }) {
  const failed = !!verdict.error;
  const facts: (string | false)[] = [
    verdict.confidence && `confidence: ${verdict.confidence}`,
    verdict.input_tokens + verdict.output_tokens > 0 && `${verdict.input_tokens}/${verdict.output_tokens} tokens`,
    verdict.latency_ms > 0 && `${(verdict.latency_ms / 1000).toFixed(1)} s`,
    `$${verdict.cost_usd.toFixed(5)}`,
  ].filter(Boolean);

  return (
    <li className="relative flex gap-3 pb-5 last:pb-0">
      {!last && <span className="absolute left-[11px] top-6 h-full w-px bg-border" aria-hidden="true" />}
      <span
        className={`relative mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full ${
          failed ? "bg-error-bg text-error" : verdict.is_final ? "bg-primary text-white" : "bg-bg text-muted ring-1 ring-border"
        }`}
        aria-hidden="true"
      >
        <Icon name={failed ? "warning" : "check"} size={13} />
      </span>
      <div className="min-w-0 flex-1 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">{STAGE_LABEL[verdict.stage] ?? verdict.stage}</span>
          <span className={`${pill} bg-bg text-text ring-1 ring-border`}>{verdict.label || "no label"}</span>
          {verdict.is_final && <span className={`${pill} bg-primary-soft text-primary`}>Final</span>}
          <span className={`${pill} ${verdict.grounded ? "bg-success-bg text-success" : "bg-warning-bg text-warning"}`}>
            {verdict.grounded ? "Quotes checked" : "Quotes not found"}
          </span>
        </div>
        <p className="mt-1 text-xs text-muted">{facts.join(" · ")}</p>
        {(verdict.reason || verdict.error) && (
          <p className={`mt-1 leading-relaxed ${failed ? "text-error" : "text-text"}`}>{verdict.reason || verdict.error}</p>
        )}
      </div>
    </li>
  );
}

export default function FindingDetailView({
  finding,
  onSend,
  busy = false,
  shortcuts = false,
}: {
  finding: FindingDetail;
  onSend: (choice: FeedbackChoice) => void;
  busy?: boolean;
  shortcuts?: boolean;
}) {
  const diff = diffWords(finding.quote_a, finding.quote_b);
  const investigation = finding.investigation;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <KindIcon kind={finding.kind} />
          <div>
            <h2 className="text-xl font-semibold text-text">{finding.topic || "(no topic)"}</h2>
            <p className="text-sm text-muted">{kindSubtitle(finding.kind)}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <FindingPills finding={finding} />
        </div>
      </div>

      <section className="rounded-xl border border-border bg-surface p-5">
        <div className="grid items-stretch gap-3 xl:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
          <Passage finding={finding} side="a" chunk={finding.chunk_a} parts={diff.a} />
          <VsCircle />
          <Passage finding={finding} side="b" chunk={finding.chunk_b} parts={diff.b} />
        </div>
        <div className="mt-4 space-y-3 border-t border-border pt-4">
          <SuggestionLine finding={finding} showRule />
          <FeedbackButtons
            kind={finding.kind}
            suggested={suggestedSide(finding)}
            onSend={onSend}
            disabled={busy}
            shortcuts={shortcuts}
          />
        </div>
      </section>

      <section className="rounded-xl border border-border bg-surface p-5 text-sm">
        <h3 className="font-semibold">Why it was flagged</h3>
        <p className="mt-1 leading-relaxed">{finding.reason}</p>
        {finding.suggested_action && (
          <>
            <h3 className="mt-4 font-semibold">Suggested action</h3>
            <p className="mt-1 leading-relaxed text-muted">{finding.suggested_action}</p>
          </>
        )}
      </section>

      <section className="rounded-xl border border-border bg-surface p-5">
        <h3 className="mb-4 font-semibold">How the audit decided</h3>
        {finding.verdicts.length === 0 ? (
          <p className="text-sm text-muted">No verdicts recorded.</p>
        ) : (
          <ol>
            {finding.verdicts.map((v, i) => (
              <Step key={v.id} verdict={v} last={i === finding.verdicts.length - 1} />
            ))}
          </ol>
        )}
      </section>

      {investigation && (
        <details className="group rounded-xl border border-border bg-surface">
          <summary className="cursor-pointer list-none px-5 py-4 font-semibold">
            <span className="mr-2 inline-block transition-transform group-open:rotate-90" aria-hidden="true">
              ›
            </span>
            Investigator agent steps ({investigation.tool_calls} tool calls → {investigation.final_label})
          </summary>
          <div className="border-t border-border px-5 py-4">
            {investigation.error && <p className="mb-2 text-sm text-error">{investigation.error}</p>}
            <ol className="space-y-2">
              {investigation.steps.map((step, i) => (
                <li key={i} className="rounded-lg border border-border bg-bg p-3 text-sm">
                  {step.type === "model" ? (
                    <>
                      <span className={`${pill} bg-primary-soft text-primary`}>Model</span>
                      {step.text && <p className="mt-2 whitespace-pre-wrap">{step.text}</p>}
                      {step.tool_requests && step.tool_requests.length > 0 && (
                        <p className="mt-1 text-muted">Asked for: {step.tool_requests.join(", ")}</p>
                      )}
                    </>
                  ) : (
                    <>
                      <span className={`${pill} bg-conflict-soft text-conflict`}>Tool: {step.name}</span>
                      <p className="mt-2 text-muted">Input: {JSON.stringify(step.input)}</p>
                      <p className="mt-1 break-words font-mono text-xs text-text">{step.output_preview}</p>
                    </>
                  )}
                </li>
              ))}
            </ol>
          </div>
        </details>
      )}
    </div>
  );
}
