import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { useAuditStatus } from "../components/AuditStatus";
import DocStateBadge from "../components/DocStateBadge"; // , { DOC_STATE }: for the "All states" filter
import ErrorBox from "../components/ErrorBox";
import Icon from "../components/Icon";
import { diffWords, type DiffPart } from "../diffWords";
import type { DocumentState, ManagedDocument, SectionChange, SectionChoice } from "../types";

type Tab = "approvals" | "all";
type Original = { id: number; path: string; text: string };

const missing = <span className="text-muted">missing</span>;
const selectStyle = "rounded-md border border-input-border bg-surface px-2 py-1.5 text-sm";
const visibleTo = (d: ManagedDocument) => (d.departments.length ? d.departments.join(", ") : "Everyone");

const LABEL: Record<string, { text: string; style: string }> = {
  contradiction: { text: "Contradiction", style: "bg-error-bg text-error" },
  same_meaning: { text: "Same meaning", style: "bg-success-bg text-success" },
  unsure: { text: "Not sure", style: "bg-warning-bg text-warning" },
  "": { text: "Not checked", style: "bg-bg text-muted" },
};
const CHECKED_BY = { judge: "checked by Claude", agent: "checked by the LangGraph agent", "": "" };

/** One modified section: the old and the new text side by side; the auditor picks one. */
function ModifiedSection({
  section,
  pick,
  disabled,
  onPick,
}: {
  section: SectionChange;
  pick: SectionChoice | undefined;
  disabled: boolean;
  onPick: (choice: SectionChoice) => void;
}) {
  const diff = useMemo(() => diffWords(section.old_text, section.new_text), [section.old_text, section.new_text]);
  const label = LABEL[section.ai_label] ?? LABEL[""];
  const sides: { choice: SectionChoice; title: string; parts: DiffPart[]; mark: string }[] = [
    { choice: "old", title: "Keep old (in use now)", parts: diff.a, mark: "bg-error-bg text-error" },
    { choice: "new", title: "Use new", parts: diff.b, mark: "bg-success-bg text-success" },
  ];
  return (
    <fieldset className="rounded-lg border border-border p-4" disabled={disabled}>
      <legend className="sr-only">{section.heading}</legend>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">{section.heading}</h3>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${label.style}`}>{label.text}</span>
        {!pick && <span className="text-xs text-warning">Pick one</span>}
      </div>
      {section.ai_reason && (
        <p className="mt-1 text-sm">
          {section.ai_reason}
          {section.checked_by && <span className="text-xs text-muted"> ({CHECKED_BY[section.checked_by]})</span>}
        </p>
      )}
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        {sides.map((side) => (
          <label
            key={side.choice}
            className={`block cursor-pointer rounded-lg border p-3 ${
              pick === side.choice ? "border-primary bg-primary-soft" : "border-border hover:bg-bg"
            }`}
          >
            <span className="flex items-center gap-2 text-sm font-medium">
              <input
                type="radio"
                name={`section-${section.id}`}
                checked={pick === side.choice}
                onChange={() => onPick(side.choice)}
              />
              {side.title}
            </span>
            <span className="mt-2 block whitespace-pre-wrap break-words text-sm">
              {side.parts.length === 0 && <span className="text-muted">(no text)</span>}
              {side.parts.map((part, i) =>
                part.changed ? (
                  <mark key={i} className={`rounded px-0.5 ${side.mark}`}>
                    {part.text}
                  </mark>
                ) : (
                  <span key={i}>{part.text}</span>
                ),
              )}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Sections that need no decision, folded. */
function SectionList({ title, note, sections }: { title: string; note: string; sections: SectionChange[] }) {
  if (sections.length === 0) return null;
  return (
    <details className="rounded-lg border border-border px-4 py-3">
      <summary className="cursor-pointer text-sm font-medium">
        {sections.length} {title} <span className="font-normal text-muted">({note})</span>
      </summary>
      <ul className="mt-3 space-y-3">
        {sections.map((s) => (
          <li key={s.id}>
            <p className="text-sm font-semibold">{s.heading}</p>
            <p className="whitespace-pre-wrap break-words text-sm text-muted">{s.new_text || s.old_text}</p>
          </li>
        ))}
      </ul>
    </details>
  );
}

function ReviewCard({
  doc,
  old,
  busy,
  onApprove,
  onReject,
  onViewOriginal,
}: {
  doc: ManagedDocument;
  old: ManagedDocument | undefined;
  busy: boolean;
  onApprove: (choices: Record<number, SectionChoice>) => void;
  onReject: () => void;
  onViewOriginal: () => void;
}) {
  const [sections, setSections] = useState<SectionChange[] | null>(null);
  const [picks, setPicks] = useState<Record<number, SectionChoice>>({});
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    let current = true;
    api
      .reviewDocument(doc.id)
      .then((review) => {
        if (!current) return;
        const start: Record<number, SectionChoice> = {};
        for (const s of review.sections) {
          if (s.change_type !== "modified") continue;
          // Picks of an earlier attempt are kept; a section that was only reworded starts with "new".
          if (s.choice) start[s.id] = s.choice;
          else if (s.ai_label === "same_meaning") start[s.id] = "new";
        }
        setPicks(start);
        setSections(review.sections);
      })
      .catch((e: Error) => current && setLoadError(e.message));
    return () => {
      current = false;
    };
  }, [doc.id]);

  const of = (type: SectionChange["change_type"]) => (sections ?? []).filter((s) => s.change_type === type);
  const modified = of("modified");
  const added = of("added");
  const kept = of("missing");
  const unchanged = of("unchanged");
  const picked = modified.filter((s) => picks[s.id]).length;
  const ready = !!sections && sections.length > 0 && picked === modified.length;

  return (
    <li className="rounded-xl border border-border bg-surface p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold">{doc.title}</h2>
            <span className="text-sm text-muted">v{doc.version}</span>
            <DocStateBadge state={doc.state} />
          </div>
          <p className="mt-1 break-all font-mono text-xs text-muted">
            {doc.path}
            {old && <> · compared with {old.path}</>}
          </p>
          <p className="mt-1 text-xs text-muted">
            Uploaded by {doc.uploaded_by ?? "?"}
            {doc.uploaded_at ? ` on ${new Date(doc.uploaded_at).toLocaleString()}` : ""}
            {doc.original_name ? ` · file: ${doc.original_name}` : ""}
          </p>
        </div>
        <div className="text-right">
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onReject}
              className="rounded-md border border-input-border bg-surface px-4 py-2 text-sm font-semibold text-error hover:bg-error-bg disabled:opacity-50"
            >
              Reject
            </button>
            <button
              type="button"
              disabled={busy || !ready}
              onClick={() => onApprove(picks)}
              className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary-hover disabled:opacity-50"
            >
              Approve
            </button>
          </div>
          {modified.length > 0 && (
            <p className="mt-1 text-xs text-muted">
              {picked} of {modified.length} picked
            </p>
          )}
        </div>
      </div>

      {doc.error && <p className="mt-3 text-sm text-error">{doc.error} Your picks were kept; you can approve again.</p>}

      <div className="mt-4 space-y-3">
        {loadError ? (
          <p className="text-sm text-error">{loadError}</p>
        ) : !sections ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : sections.length === 0 ? (
          <p className="text-sm text-warning">
            This version was not compared with the final document. Reject it and ask for it to be uploaded again.
          </p>
        ) : (
          <>
            <p className="text-sm text-muted">
              {modified.length} modified · {added.length} added · {kept.length} missing · {unchanged.length} unchanged
            </p>
            {modified.map((s) => (
              <ModifiedSection
                key={s.id}
                section={s}
                pick={picks[s.id]}
                disabled={busy}
                onPick={(choice) => setPicks((p) => ({ ...p, [s.id]: choice }))}
              />
            ))}
            <SectionList title="added" note="included in the final document" sections={added} />
            <SectionList title="missing in the new version" note="kept from the old version" sections={kept} />
            <SectionList title="unchanged" note="kept as they are" sections={unchanged} />
          </>
        )}
        <button type="button" onClick={onViewOriginal} className="rounded-md text-sm font-medium text-primary hover:underline">
          View full text of the new version
        </button>
      </div>
    </li>
  );
}

function OriginalPanel({ original, onClose }: { original: Original; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label={`Original of ${original.path}`}>
      <button type="button" className="absolute inset-0 bg-overlay" aria-label="Close" onClick={onClose} />
      <aside className="absolute inset-y-0 right-0 flex w-full max-w-2xl flex-col bg-surface shadow-xl">
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <h2 className="min-w-0 truncate font-mono text-sm font-medium">{original.path}</h2>
          <button type="button" onClick={onClose} className="rounded-md p-1 text-muted hover:bg-bg hover:text-text" aria-label="Close">
            <Icon name="close" />
          </button>
        </div>
        <pre className="flex-1 overflow-auto whitespace-pre-wrap p-5 text-xs leading-5">{original.text}</pre>
      </aside>
    </div>
  );
}

export default function DocumentsPage() {
  const { refresh } = useAuditStatus();
  const [docs, setDocs] = useState<ManagedDocument[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<Tab | null>(null); // null = choose after loading
  const [search, setSearch] = useState("");
  const [state] = useState<DocumentState | "">(""); // , setState: for the "All states" filter
  const [original, setOriginal] = useState<Original | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(() => {
    api
      .kbDocuments()
      .then((data) => {
        setDocs(data);
        setError("");
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);

  // Refresh while the worker is still busy with a document.
  const moving = docs.some((d) => ["processing", "awaiting_audit", "building"].includes(d.state));
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [moving, load]);

  const waiting = docs.filter((d) => d.state === "awaiting_approval");
  const activeTab: Tab = tab ?? (waiting.length > 0 ? "approvals" : "all");
  const byId = useMemo(() => new Map(docs.map((d) => [d.id, d])), [docs]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return docs.filter(
      (d) =>
        (!state || d.state === state) &&
        (!q || [d.path, d.title, d.doc_id, d.owner].some((v) => (v ?? "").toLowerCase().includes(q))),
    );
  }, [docs, search, state]);

  async function showOriginal(id: number) {
    try {
      setOriginal(await api.originalText(id));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  /** choices: approve with these picks; null: reject. */
  async function decide(id: number, choices: Record<number, SectionChoice> | null) {
    const question = choices
      ? "Approve? A new final document is created from your picks, and the chat uses it from then on."
      : "Reject this version? The current final document stays in use.";
    if (!window.confirm(question)) return;
    setBusy(id);
    try {
      await (choices ? api.approveDocument(id, choices) : api.rejectDocument(id));
      load();
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const tabButton = (key: Tab, label: string, count: number) => (
    <button
      type="button"
      role="tab"
      aria-selected={activeTab === key}
      onClick={() => setTab(key)}
      className={`-mb-px border-b-2 px-1 pb-2 text-sm font-medium ${
        activeTab === key ? "border-primary text-primary" : "border-transparent text-muted hover:text-text"
      }`}
    >
      {label}
      <span
        className={`ml-2 rounded-full px-2 py-0.5 text-xs ${
          key === "approvals" && count > 0 ? "bg-warning-bg text-warning" : "bg-bg text-muted"
        }`}
      >
        {count}
      </span>
    </button>
  );

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-text">Documents</h1>
        <p className="mt-1 text-sm text-muted">
          Review the changed sections of new versions and pick the old or the new text. The chat only uses the{" "}
          <b>live</b> final documents; uploads and previous finals are kept as history.
        </p>
      </div>

      <div className="flex gap-6 border-b border-border" role="tablist">
        {tabButton("approvals", "Awaiting approval", waiting.length)}
        {tabButton("all", "All documents", docs.length)}
      </div>

      {error && <ErrorBox message={error} />}
      {loading && <p className="text-sm text-muted">Loading…</p>}

      {!loading && activeTab === "approvals" && (
        <>
          {waiting.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted">
              No new versions are waiting for approval.
            </p>
          ) : (
            <ul className="space-y-4">
              {waiting.map((d) => (
                <ReviewCard
                  key={d.id}
                  doc={d}
                  old={d.replaces ? byId.get(d.replaces) : undefined}
                  busy={busy === d.id}
                  onApprove={(choices) => decide(d.id, choices)}
                  onReject={() => decide(d.id, null)}
                  onViewOriginal={() => showOriginal(d.id)}
                />
              ))}
            </ul>
          )}
        </>
      )}

      {!loading && activeTab === "all" && (
        <>
          <div className="flex flex-wrap gap-2">
            <label className="min-w-48 flex-1">
              <span className="sr-only">Search</span>
              <input
                type="search"
                className={`${selectStyle} w-full`}
                placeholder="Search name, title, ID or owner…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            {/* <label>
              <span className="sr-only">State</span>
              <select className={selectStyle} value={state} onChange={(e) => setState(e.target.value as DocumentState | "")}>
                <option value="">All states</option>
                {(Object.keys(DOC_STATE) as DocumentState[]).map((s) => (
                  <option key={s} value={s}>
                    {DOC_STATE[s].label}
                  </option>
                ))}
              </select>
            </label> */}
          </div>

          <div className="overflow-x-auto rounded-xl border border-border bg-surface">
            <table className="w-full text-left text-sm">
              <thead className="bg-bg text-xs uppercase text-muted">
                <tr>
                  <th className="px-3 py-2.5">Document</th>
                  <th className="px-3 py-2.5">State</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5">Owner</th>
                  <th className="px-3 py-2.5">Visible in chat to</th>
                  {/* <th className="px-3 py-2.5">Source</th>
                  <th className="px-3 py-2.5 text-right">Chunks</th>
                  <th className="px-3 py-2.5" /> */}
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-3 py-6 text-muted">
                      {docs.length === 0 ? "The knowledge base is empty." : "No documents match these filters."}
                    </td>
                  </tr>
                )}
                {filtered.map((d) => (
                  <tr key={d.id} className="border-t border-border align-top">
                    <td className="px-3 py-2.5">
                      <p className="font-medium">{d.title || missing}</p>
                      <p className="break-all font-mono text-xs text-muted">{d.path}</p>
                      {d.doc_id && (
                        <p className="text-xs text-muted">
                          ID {d.doc_id} · v{d.version || "?"}
                        </p>
                      )}
                      {/* {(d.region || d.audience) && (
                        <p className="text-xs text-muted">
                          {[d.region && `region: ${d.region}`, d.audience && `audience: ${d.audience}`].filter(Boolean).join(" · ")}
                        </p>
                      )} */}
                      {d.replaces && <p className="text-xs text-muted">replaces {byId.get(d.replaces)?.path ?? `document ${d.replaces}`}</p>}
                    </td>
                    <td className="px-3 py-2.5">
                      <DocStateBadge state={d.state} />
                      {d.error && <p className="mt-1 max-w-xs text-xs text-error">{d.error}</p>}
                    </td>
                    {/* <td className="px-3 py-2.5">
                      {d.doc_type || missing} / {d.version || missing}
                    </td> */}
                    <td className="px-3 py-2.5">{d.status || missing}</td>
                    <td className="px-3 py-2.5">{d.owner || missing}</td>
                    <td className="px-3 py-2.5">{visibleTo(d)}</td>
                    {/* <td className="px-3 py-2.5 text-xs">
                      {d.source === "upload" ? `upload by ${d.uploaded_by ?? "?"}` : d.source === "consolidated" ? "final document" : "existing KB"}
                      {d.source === "upload" && d.original_name && <p className="text-muted">file: {d.original_name}</p>}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{d.chunk_count}</td>
                    <td className="px-3 py-2.5">
                      <button type="button" onClick={() => showOriginal(d.id)} className="whitespace-nowrap rounded-md text-primary hover:underline">
                        View original
                      </button>
                    </td> */}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {original && <OriginalPanel original={original} onClose={() => setOriginal(null)} />}
    </div>
  );
}
