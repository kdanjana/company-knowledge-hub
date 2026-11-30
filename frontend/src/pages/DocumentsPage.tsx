import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { useAuditStatus } from "../components/AuditStatus";
import DocStateBadge, { DOC_STATE } from "../components/DocStateBadge";
import ErrorBox from "../components/ErrorBox";
import Icon from "../components/Icon";
import { diffLines, type LineDiff } from "../diffWords";
import type { DocumentState, ManagedDocument } from "../types";

type Tab = "approvals" | "all";
type Original = { id: number; path: string; text: string };

const missing = <span className="text-muted">missing</span>;
const selectStyle = "rounded-md border border-input-border bg-surface px-2 py-1.5 text-sm";
const visibleTo = (d: ManagedDocument) => (d.departments.length ? d.departments.join(", ") : "Everyone");

/** Fields compared between the version in use and the new one. */
const FIELDS: { label: string; value: (d: ManagedDocument) => string }[] = [
  { label: "Title", value: (d) => d.title },
  { label: "Type", value: (d) => d.doc_type },
  { label: "Version", value: (d) => d.version },
  { label: "Effective date", value: (d) => d.effective_date ?? "" },
  { label: "Status", value: (d) => d.status },
  { label: "Owner", value: (d) => d.owner },
  { label: "Region", value: (d) => d.region },
  { label: "Audience", value: (d) => d.audience },
  { label: "Visible in chat to", value: visibleTo },
];

// Unchanged stretches longer than this are folded, so the changes stand out.
const CONTEXT = 2;

function DiffView({ rows }: { rows: LineDiff[] }) {
  const [unfolded, setUnfolded] = useState<Set<number>>(new Set());
  const blocks: ({ kind: "rows"; rows: LineDiff[] } | { kind: "fold"; start: number; rows: LineDiff[] })[] = [];
  let i = 0;
  while (i < rows.length) {
    if (rows[i].kind !== "same") {
      blocks.push({ kind: "rows", rows: [rows[i++]] });
      continue;
    }
    let j = i;
    while (j < rows.length && rows[j].kind === "same") j++;
    const run = rows.slice(i, j);
    const head = i === 0 ? 0 : CONTEXT;
    const tail = j === rows.length ? 0 : CONTEXT;
    if (run.length > head + tail + 2 && !unfolded.has(i)) {
      blocks.push({ kind: "rows", rows: run.slice(0, head) });
      blocks.push({ kind: "fold", start: i, rows: run.slice(head, run.length - tail) });
      blocks.push({ kind: "rows", rows: run.slice(run.length - tail) });
    } else {
      blocks.push({ kind: "rows", rows: run });
    }
    i = j;
  }

  const added = rows.filter((r) => r.kind === "added").length;
  const removed = rows.filter((r) => r.kind === "removed").length;
  const LINE = { same: "text-text", removed: "bg-error-bg text-error", added: "bg-success-bg text-success" };
  const SIGN = { same: " ", removed: "−", added: "+" };

  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <p className="border-b border-border bg-bg px-3 py-1.5 text-xs text-muted">
        <span className="text-success">+{added} added</span> · <span className="text-error">−{removed} removed</span> lines
      </p>
      <div className="max-h-[28rem] overflow-auto font-mono text-xs leading-5">
        {blocks.map((b, k) =>
          b.kind === "fold" ? (
            <button
              key={k}
              type="button"
              onClick={() => setUnfolded((u) => new Set(u).add(b.start))}
              className="block w-full bg-bg px-3 py-1 text-left text-primary hover:underline"
            >
              … {b.rows.length} unchanged lines (show)
            </button>
          ) : (
            b.rows.map((r, n) => (
              <div key={`${k}-${n}`} className={`flex whitespace-pre-wrap px-3 ${LINE[r.kind]}`}>
                <span className="w-4 shrink-0 select-none" aria-label={r.kind === "same" ? undefined : r.kind}>
                  {SIGN[r.kind]}
                </span>
                <span className="min-w-0 break-words">{r.text || " "}</span>
              </div>
            ))
          ),
        )}
      </div>
    </div>
  );
}

function ApprovalCard({
  doc,
  old,
  busy,
  onDecide,
  onViewOriginal,
}: {
  doc: ManagedDocument;
  old: ManagedDocument | undefined;
  busy: boolean;
  onDecide: (approve: boolean) => void;
  onViewOriginal: () => void;
}) {
  const [diff, setDiff] = useState<LineDiff[] | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const [diffError, setDiffError] = useState("");

  async function toggleDiff() {
    if (showDiff) return setShowDiff(false);
    setShowDiff(true);
    if (diff || !old) return;
    try {
      const [a, b] = await Promise.all([api.originalText(old.id), api.originalText(doc.id)]);
      setDiff(diffLines(a.text, b.text));
    } catch (e) {
      setDiffError((e as Error).message);
    }
  }

  return (
    <li className="rounded-xl border border-border bg-surface p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold">{doc.title}</h2>
            <DocStateBadge state={doc.state} />
          </div>
          <p className="mt-1 break-all font-mono text-xs text-muted">
            {doc.path}
            {old && <> · replaces {old.path}</>}
          </p>
          <p className="mt-1 text-xs text-muted">
            Uploaded by {doc.uploaded_by ?? "?"}
            {doc.uploaded_at ? ` on ${new Date(doc.uploaded_at).toLocaleString()}` : ""}
            {doc.original_name ? ` · file: ${doc.original_name}` : ""}
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => onDecide(false)}
            className="rounded-md border border-input-border bg-surface px-4 py-2 text-sm font-semibold text-error hover:bg-error-bg disabled:opacity-50"
          >
            Reject
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onDecide(true)}
            className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary-hover disabled:opacity-50"
          >
            Approve
          </button>
        </div>
      </div>

      <div className="mt-4 overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-left text-sm">
          <thead className="bg-bg text-xs uppercase text-muted">
            <tr>
              <th className="px-3 py-2">Field</th>
              <th className="px-3 py-2">In use now</th>
              <th className="px-3 py-2">New version</th>
            </tr>
          </thead>
          <tbody>
            {FIELDS.map((f) => {
              const before = old ? f.value(old) : "";
              const after = f.value(doc);
              const changed = !!old && before !== after;
              return (
                <tr key={f.label} className="border-t border-border">
                  <td className="px-3 py-1.5 text-muted">{f.label}</td>
                  <td className="px-3 py-1.5">{old ? before || missing : "—"}</td>
                  <td className={`px-3 py-1.5 ${changed ? "font-semibold" : ""}`}>
                    {after || missing}
                    {changed && <span className="ml-2 rounded bg-warning-bg px-1.5 text-xs font-medium text-warning">changed</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="mt-4">
        <div className="flex flex-wrap gap-4">
          {old && (
            <button type="button" onClick={toggleDiff} className="rounded-md text-sm font-medium text-primary hover:underline">
              {showDiff ? "Hide text changes" : "Compare the text with the version in use"}
            </button>
          )}
          <button type="button" onClick={onViewOriginal} className="rounded-md text-sm font-medium text-primary hover:underline">
            View full text
          </button>
        </div>
        {old && showDiff && (
          <div className="mt-2">
            {diffError ? (
              <p className="text-sm text-error">{diffError}</p>
            ) : diff ? (
              <DiffView rows={diff} />
            ) : (
              <p className="text-sm text-muted">Loading…</p>
            )}
          </div>
        )}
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
  const [state, setState] = useState<DocumentState | "">("");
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

  async function decide(id: number, approve: boolean) {
    const question = approve
      ? "Approve this version? It goes live and the document it replaces is marked superseded."
      : "Reject this version? It will not be used.";
    if (!window.confirm(question)) return;
    setBusy(id);
    try {
      await (approve ? api.approveDocument(id) : api.rejectDocument(id));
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
          The company's existing documents (loaded with <code className="rounded border border-border bg-surface px-1 text-text">seed_kb</code>)
          and documents uploaded by employees. Only <b>live</b> documents that are not superseded are used by the chat.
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
                <ApprovalCard
                  key={d.id}
                  doc={d}
                  old={d.replaces ? byId.get(d.replaces) : undefined}
                  busy={busy === d.id}
                  onDecide={(approve) => decide(d.id, approve)}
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
            <label>
              <span className="sr-only">State</span>
              <select className={selectStyle} value={state} onChange={(e) => setState(e.target.value as DocumentState | "")}>
                <option value="">All states</option>
                {(Object.keys(DOC_STATE) as DocumentState[]).map((s) => (
                  <option key={s} value={s}>
                    {DOC_STATE[s].label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="overflow-x-auto rounded-xl border border-border bg-surface">
            <table className="w-full text-left text-sm">
              <thead className="bg-bg text-xs uppercase text-muted">
                <tr>
                  <th className="px-3 py-2.5">Document</th>
                  <th className="px-3 py-2.5">State</th>
                  <th className="px-3 py-2.5">Type / version</th>
                  <th className="px-3 py-2.5">Effective</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5">Owner</th>
                  <th className="px-3 py-2.5">Visible in chat to</th>
                  <th className="px-3 py-2.5">Source</th>
                  <th className="px-3 py-2.5 text-right">Chunks</th>
                  <th className="px-3 py-2.5" />
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={10} className="px-3 py-6 text-muted">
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
                      {(d.region || d.audience) && (
                        <p className="text-xs text-muted">
                          {[d.region && `region: ${d.region}`, d.audience && `audience: ${d.audience}`].filter(Boolean).join(" · ")}
                        </p>
                      )}
                      {d.replaces && <p className="text-xs text-muted">replaces {byId.get(d.replaces)?.path ?? `document ${d.replaces}`}</p>}
                    </td>
                    <td className="px-3 py-2.5">
                      <DocStateBadge state={d.state} />
                      {d.error && <p className="mt-1 max-w-xs text-xs text-error">{d.error}</p>}
                    </td>
                    <td className="px-3 py-2.5">
                      {d.doc_type || missing} / {d.version || missing}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">{d.effective_date ?? missing}</td>
                    <td className="px-3 py-2.5">{d.status || missing}</td>
                    <td className="px-3 py-2.5">{d.owner || missing}</td>
                    <td className="px-3 py-2.5">{visibleTo(d)}</td>
                    <td className="px-3 py-2.5 text-xs">
                      {d.source === "upload" ? `upload by ${d.uploaded_by ?? "?"}` : "existing KB"}
                      {d.source === "upload" && d.original_name && <p className="text-muted">file: {d.original_name}</p>}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{d.chunk_count}</td>
                    <td className="px-3 py-2.5">
                      <button type="button" onClick={() => showOriginal(d.id)} className="whitespace-nowrap rounded-md text-primary hover:underline">
                        View original
                      </button>
                    </td>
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
