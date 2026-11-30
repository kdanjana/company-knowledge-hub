import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import { api } from "../api";
import { useAuth } from "../auth";
import DocStateBadge from "../components/DocStateBadge";
import ErrorBox from "../components/ErrorBox";
import Icon from "../components/Icon";
import type { DocumentState, ManagedDocument, NamePreview, UploadForm, UploadStandards } from "../types";

type Mode = "new" | "version";
type Step = 1 | 2 | 3;

const EMPTY_FORM: UploadForm = {
  doc_id: "",
  title: "",
  doc_type: "",
  effective_date: "",
  status: "active",
  owner: "",
  region: "",
  audience: "",
  visibility: "department",
  replaces: "",
};

const STEPS: { n: Step; label: string }[] = [
  { n: 1, label: "File" },
  { n: 2, label: "Details" },
  { n: 3, label: "Check and upload" },
];

// What each state means for the person who uploaded the document.
const STATE_HELP: Record<DocumentState, string> = {
  processing: "Being split into sections and embedded.",
  awaiting_audit: "Waiting for the next audit. Not used in chat yet.",
  live: "Used in chat. Sections that conflict with other documents wait for an auditor.",
  awaiting_approval: "New version: an auditor must approve it. The old version is still used.",
  rejected: "An auditor rejected this version. It is not used.",
  failed: "Processing failed (see the error). Fix the file and upload it again.",
};

const inputStyle = "w-full rounded-md border border-input-border bg-surface px-3 py-2 text-sm";
const codeStyle = "rounded border border-border bg-surface px-1 text-text";

/** Same rule as the backend (kb/standards.py): "Refund Policy (UAE)" -> "refund-policy-uae". */
function slugify(text: string, max = 60): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "");
}

/** Reads simple "key: value" lines from the --- block at the top of a Markdown file. */
function parseFrontMatter(text: string): Record<string, string> {
  const match = text.match(/^﻿?---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n/);
  if (!match) return {};
  const values: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_]+):\s*(.*)$/);
    if (kv && kv[2] && !kv[2].startsWith("[")) values[kv[1]] = kv[2].replace(/^["']|["']$/g, "").trim();
  }
  return values;
}

/** Returns the allowed spelling of a value (ignoring case), or "" if it is not in the list. */
function inList(value: string | undefined, list: string[]): string {
  return list.find((option) => option.toLowerCase() === (value ?? "").toLowerCase()) ?? "";
}

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-text">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted">{hint}</span>}
    </label>
  );
}

function Select({ value, onChange, options, empty }: {
  value: string;
  onChange: (e: ChangeEvent<HTMLSelectElement>) => void;
  options: string[];
  empty?: string;
}) {
  return (
    <select className={inputStyle} value={value} onChange={onChange}>
      {empty !== undefined && <option value="">{empty}</option>}
      {options.map((o) => (
        <option key={o} value={o}>
          {o}
        </option>
      ))}
    </select>
  );
}

function Stepper({ step, onGo }: { step: Step; onGo: (s: Step) => void }) {
  return (
    <ol className="flex items-center gap-2 text-sm">
      {STEPS.map((s, i) => {
        const done = s.n < step;
        const current = s.n === step;
        return (
          <li key={s.n} className="flex items-center gap-2">
            {i > 0 && <span className={`h-px w-6 sm:w-10 ${done || current ? "bg-primary" : "bg-border"}`} aria-hidden="true" />}
            <button
              type="button"
              disabled={!done}
              onClick={() => onGo(s.n)}
              aria-current={current ? "step" : undefined}
              className="flex items-center gap-2 rounded-md disabled:cursor-default"
            >
              <span
                className={`flex size-6 items-center justify-center rounded-full text-xs font-semibold ${
                  done ? "bg-primary text-white" : current ? "bg-primary-soft text-primary ring-2 ring-primary" : "bg-bg text-muted ring-1 ring-border"
                }`}
              >
                {done ? <Icon name="check" size={13} /> : s.n}
              </span>
              <span className={`hidden sm:inline ${current ? "font-medium text-text" : "text-muted"}`}>{s.label}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** Uploaded -> Processed -> Audited -> Result, for one of my uploads. */
function UploadProgress({ state }: { state: DocumentState }) {
  // How many steps are done, and how the last one ended.
  const reached: Record<DocumentState, number> = {
    processing: 1,
    failed: 1,
    awaiting_audit: 2,
    awaiting_approval: 3,
    rejected: 4,
    live: 4,
  };
  const done = reached[state];
  const labels = ["Uploaded", "Processed", "Audited", state === "rejected" ? "Rejected" : state === "awaiting_approval" ? "Approval" : "Live"];
  return (
    <ol className="mt-2 flex items-center gap-1" aria-label={`Progress: ${labels.slice(0, done).join(", ")}`}>
      {labels.map((label, i) => {
        const isDone = i < done;
        const failedHere = state === "failed" && i === 1;
        const waitingHere = !isDone && i === done && state !== "failed";
        return (
          <li key={label} className="flex flex-1 flex-col gap-1">
            <span
              className={`h-1.5 rounded-full ${
                failedHere
                  ? "bg-error"
                  : isDone
                    ? state === "rejected" && i === 3
                      ? "bg-held"
                      : "bg-success"
                    : waitingHere
                      ? "animate-pulse bg-primary/50"
                      : "bg-border"
              }`}
            />
            <span className={`text-[11px] ${isDone || waitingHere || failedHere ? "text-text" : "text-muted"}`}>
              {failedHere ? "Failed" : label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export default function UploadPage() {
  const { me } = useAuth();
  const [standards, setStandards] = useState<UploadStandards | null>(null);
  const [step, setStep] = useState<Step>(1);
  const [mode, setMode] = useState<Mode>("new");
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const [form, setForm] = useState<UploadForm>(EMPTY_FORM);
  const [idEdited, setIdEdited] = useState(false); // stop filling the ID from the title once the user typed one
  const [preview, setPreview] = useState<NamePreview | null>(null);
  const [docs, setDocs] = useState<ManagedDocument[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);

  const load = useCallback(() => {
    api
      .kbDocuments()
      .then(setDocs)
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  useEffect(() => {
    api
      .standards()
      .then((s) => {
        setStandards(s);
        // Owner defaults to the uploader's department.
        setForm((f) => ({ ...f, owner: f.owner || inList(me?.department, s.owners) }));
      })
      .catch((e: Error) => setError(e.message));
  }, [me?.department]);

  // Live preview of the standard name, from the server (it knows the latest version of every document).
  useEffect(() => {
    if (mode === "version" && !form.replaces) return setPreview(null);
    if (mode === "new" && !form.doc_id && !form.title) return setPreview(null);
    const timer = setTimeout(() => {
      const params = mode === "version" ? { replaces: form.replaces } : { doc_id: form.doc_id, title: form.title };
      api
        .namePreview(params)
        .then(setPreview)
        .catch(() => setPreview(null));
    }, 300);
    return () => clearTimeout(timer);
  }, [mode, form.doc_id, form.title, form.replaces]);

  const myUploads = docs.filter((d) => d.source === "upload" && d.uploaded_by === me?.username);
  const replaceable = docs.filter((d) => d.state === "live" && d.status !== "superseded");

  // Refresh while one of my uploads is still moving through processing / audit.
  const moving = myUploads.some((d) => d.state === "processing" || d.state === "awaiting_audit");
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, [moving, load]);

  function switchMode(next: Mode) {
    setMode(next);
    setForm((f) => ({ ...EMPTY_FORM, owner: f.owner, effective_date: f.effective_date, visibility: f.visibility }));
    setIdEdited(false);
    setMessage("");
  }

  function setTitle(e: ChangeEvent<HTMLInputElement>) {
    const title = e.target.value;
    setForm((f) => ({ ...f, title, doc_id: mode === "new" && !idEdited ? slugify(title) : f.doc_id }));
  }

  function setDocId(e: ChangeEvent<HTMLInputElement>) {
    setIdEdited(true);
    setForm((f) => ({ ...f, doc_id: e.target.value.toLowerCase() }));
  }

  // New version: copy the details of the document it replaces; the user changes only what is different.
  function chooseReplaced(e: ChangeEvent<HTMLSelectElement>) {
    const old = docs.find((d) => String(d.id) === e.target.value);
    if (!old || !standards) return setForm((f) => ({ ...f, replaces: e.target.value }));
    setForm((f) => ({
      ...f,
      replaces: String(old.id),
      title: old.title,
      doc_type: inList(old.doc_type, standards.doc_types),
      owner: inList(old.owner, standards.owners) || f.owner,
      region: inList(old.region, standards.regions),
      audience: inList(old.audience, standards.audiences),
      visibility: old.departments.length ? "department" : "everyone",
    }));
  }

  async function chooseFile(e: ChangeEvent<HTMLInputElement>) {
    const chosen = e.target.files?.[0] ?? null;
    if (!chosen) return; // the file dialog was cancelled: keep the file chosen before
    setFile(chosen);
    setMessage("");
    if (!standards) return;
    // Pre-fill empty fields from the file's front-matter. Values typed by the user are kept.
    const meta = parseFrontMatter(await chosen.text());
    if (mode === "new" && meta.doc_id && !form.doc_id) setIdEdited(true);
    setForm((f) => ({
      ...f,
      doc_id: mode === "new" ? f.doc_id || (meta.doc_id ?? "") || slugify(f.title || meta.title || "") : f.doc_id,
      title: f.title || meta.title || "",
      doc_type: f.doc_type || inList(meta.doc_type, standards.doc_types),
      effective_date: f.effective_date || meta.effective_date || "",
      status: meta.status === "draft" ? "draft" : f.status,
      owner: f.owner || inList(meta.owner, standards.owners),
      region: f.region || inList(meta.region, standards.regions),
      audience: f.audience || inList(meta.audience, standards.audiences),
    }));
  }

  const set = (key: keyof UploadForm) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  const step1Ready = !!file && (mode === "new" || !!form.replaces);
  const step2Ready =
    !!form.title && (mode === "version" || !!form.doc_id) && !!form.doc_type && !!form.owner && !!form.effective_date && !!form.status;
  const canSend = step1Ready && step2Ready && !sending && !!preview?.name && !preview.error;

  async function submit(e: FormEvent) {
    e.preventDefault();
    // "Next" (or Enter in a field) moves to the next step; only step 3 uploads.
    if (step === 1) {
      if (step1Ready) setStep(2);
      return;
    }
    if (step === 2) {
      if (step2Ready) setStep(3);
      return;
    }
    if (!file || !canSend) return;
    setSending(true);
    setError("");
    setMessage("");
    try {
      const payload = mode === "version" ? { ...form, doc_id: "" } : { ...form, replaces: "" };
      const doc = await api.uploadDocument(file, payload);
      setMessage(`Uploaded as ${doc.path}. It is being processed; an audit runs automatically afterwards.`);
      setFile(null);
      setFileKey((k) => k + 1); // empties the file input, so the same file can be chosen again
      switchMode(mode);
      setStep(1);
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  }

  if (!standards) return error ? <ErrorBox message={error} /> : <p className="text-sm text-muted">Loading…</p>;

  const replaced = docs.find((d) => String(d.id) === form.replaces);
  const summary: [string, string][] = [
    ["File", file?.name ?? "—"],
    ...(mode === "version" ? ([["New version of", replaced ? `${replaced.title} (v${replaced.version || "?"})` : "—"]] as [string, string][]) : []),
    ["Title", form.title],
    ...(mode === "new" ? ([["Document ID", form.doc_id]] as [string, string][]) : []),
    ["Type", form.doc_type],
    ["Owner", form.owner],
    ["Effective date", form.effective_date],
    ["Status", form.status],
    ["Region", form.region || "(not set)"],
    ["Audience", form.audience || "(not set)"],
    ["Visible in chat to", form.visibility === "everyone" ? "Everyone in the company" : `Only ${me?.department || "my department"}`],
  ];

  const nextButton = "rounded-md bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-hover disabled:opacity-50";
  const backButton = "rounded-md border border-input-border bg-surface px-4 py-2 text-sm font-medium hover:bg-bg";

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-text">Upload a document</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">
          Markdown (.md) only, any file name: it is saved as <code className={codeStyle}>document-id__v&lt;version&gt;.md</code>.
          A new document is checked by an audit before the chat uses it; sections that conflict with existing documents wait for
          an auditor. A new version always needs an auditor's approval.
        </p>
      </div>

      {error && <ErrorBox message={error} />}
      {message && (
        <p className="flex gap-2 rounded-lg border border-success/30 bg-success-bg p-3 text-sm text-success">
          <Icon name="check" size={16} className="mt-px" />
          {message}
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <form onSubmit={submit} className="rounded-xl border border-border bg-surface">
          <div className="border-b border-border px-5 py-4">
            <Stepper step={step} onGo={setStep} />
          </div>

          <div className="space-y-4 p-5">
            {step === 1 && (
              <>
                <div className="grid gap-2 sm:grid-cols-2" role="group" aria-label="What are you uploading?">
                  {(["new", "version"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => switchMode(m)}
                      aria-pressed={mode === m}
                      className={`rounded-lg border p-3 text-left text-sm ${
                        mode === m ? "border-primary bg-primary-soft ring-1 ring-primary" : "border-border hover:bg-bg"
                      }`}
                    >
                      <p className="font-medium">{m === "new" ? "New document" : "New version"}</p>
                      <p className="mt-0.5 text-xs text-muted">
                        {m === "new" ? "A document the knowledge base does not have yet." : "Replaces a live document after approval."}
                      </p>
                    </button>
                  ))}
                </div>

                <label className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border-2 border-dashed border-input-border px-4 py-8 text-center text-sm hover:border-primary/50 hover:bg-bg">
                  <Icon name="upload" size={24} className="text-primary" />
                  {file ? (
                    <span>
                      <span className="font-medium">{file.name}</span>
                      <span className="text-muted"> · {(file.size / 1024).toFixed(1)} KB · choose another</span>
                    </span>
                  ) : (
                    <span>
                      <span className="font-medium text-primary">Choose a .md file</span>
                      <span className="block text-xs text-muted">Empty fields in the next step are filled from its front-matter.</span>
                    </span>
                  )}
                  <input key={fileKey} type="file" accept=".md,text/markdown" onChange={chooseFile} className="sr-only" />
                </label>

                {mode === "version" && (
                  <Field label="New version of *" hint="The new version keeps this document's ID; its details are copied.">
                    <select className={inputStyle} value={form.replaces} onChange={chooseReplaced}>
                      <option value="">(choose a document)</option>
                      {replaceable.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.title} · {d.doc_id || d.path} · v{d.version || "?"}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
              </>
            )}

            {step === 2 && (
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Title *">
                  <input className={inputStyle} value={form.title} onChange={setTitle} required maxLength={standards.title_max} />
                </Field>
                {mode === "new" && (
                  <Field
                    label="Document ID *"
                    hint={`Made from the title. Lowercase letters, digits and hyphens, at most ${standards.doc_id_max} characters.`}
                  >
                    <input className={`${inputStyle} font-mono`} value={form.doc_id} onChange={setDocId} required placeholder="refund-policy-uae" />
                  </Field>
                )}
                <Field label="Type *">
                  <Select value={form.doc_type} onChange={set("doc_type")} options={standards.doc_types} empty="(choose)" />
                </Field>
                <Field label="Owner (team responsible) *">
                  <Select value={form.owner} onChange={set("owner")} options={standards.owners} empty="(choose)" />
                </Field>
                <Field label="Effective date *">
                  <input type="date" className={inputStyle} value={form.effective_date} onChange={set("effective_date")} required />
                </Field>
                <Field label="Status *">
                  <Select value={form.status} onChange={set("status")} options={standards.statuses} />
                </Field>
                <Field label="Region" hint="Optional. Helps the audit tell 'India: 3 days' and 'UAE: 5 days' apart.">
                  <Select value={form.region} onChange={set("region")} options={standards.regions} empty="(not set)" />
                </Field>
                <Field label="Audience" hint="Optional. E.g. employees vs delivery partners.">
                  <Select value={form.audience} onChange={set("audience")} options={standards.audiences} empty="(not set)" />
                </Field>
                <Field label="Who can see it in chat">
                  <select className={inputStyle} value={form.visibility} onChange={set("visibility")}>
                    <option value="department">Only my department{me?.department ? ` (${me.department})` : ""}</option>
                    <option value="everyone">Everyone in the company</option>
                  </select>
                </Field>
              </div>
            )}

            {step === 3 && (
              <>
                <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
                  {summary.map(([label, value]) => (
                    <div key={label} className="contents">
                      <dt className="text-muted">{label}</dt>
                      <dd className="font-medium">{value || "—"}</dd>
                    </div>
                  ))}
                </dl>
                <div className="rounded-md border border-border bg-bg p-3 text-sm">
                  <span className="text-muted">Will be saved as: </span>
                  {preview?.name ? (
                    <code className="font-medium">{preview.name}</code>
                  ) : preview?.error ? (
                    <span className="text-error">{preview.error}</span>
                  ) : (
                    <span className="text-muted">checking…</span>
                  )}
                </div>
                <p className="text-xs text-muted">
                  After upload: processing → audit →{" "}
                  {mode === "version" ? "an auditor approves or rejects the new version." : "live (conflicting sections wait for an auditor)."}
                </p>
              </>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-border px-5 py-3">
            {step > 1 ? (
              <button type="button" onClick={() => setStep((s) => (s - 1) as Step)} className={backButton}>
                Back
              </button>
            ) : (
              <span />
            )}
            {step < 3 ? (
              <button type="submit" disabled={step === 1 ? !step1Ready : !step2Ready} className={nextButton}>
                Next
              </button>
            ) : (
              <button type="submit" disabled={!canSend} className={nextButton}>
                {sending ? "Uploading…" : "Upload"}
              </button>
            )}
          </div>
        </form>

        <section>
          <h2 className="mb-2 font-semibold text-text">My uploads</h2>
          {myUploads.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted">
              You have not uploaded anything yet.
            </p>
          ) : (
            <ul className="space-y-2">
              {myUploads.map((d) => (
                <li key={d.id} className="rounded-xl border border-border bg-surface p-3 text-sm">
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 font-medium">{d.title}</p>
                    <DocStateBadge state={d.state} />
                  </div>
                  <p className="break-all font-mono text-xs text-muted">{d.path}</p>
                  <UploadProgress state={d.state} />
                  <p className="mt-2 text-xs text-muted">{STATE_HELP[d.state]}</p>
                  <p className="mt-1 text-xs text-muted">
                    file: {d.original_name} · {d.departments.length ? d.departments.join(", ") : "Everyone"}
                    {d.uploaded_at ? ` · ${new Date(d.uploaded_at).toLocaleString()}` : ""}
                  </p>
                  {d.error && <p className="mt-1 text-xs text-error">{d.error}</p>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
