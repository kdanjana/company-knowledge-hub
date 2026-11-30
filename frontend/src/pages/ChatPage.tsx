import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../api";
import { useAuth } from "../auth";
import Icon from "../components/Icon";
import type { ChatMessage, Citation, Conversation, DroppedPassage } from "../types";

const EXAMPLE = "How many days do customers have to request a refund in India?";

/** Which passages this user's questions are searched in (same rule as the backend's department filter). */
function scopeText(role: string | undefined, department: string | undefined): string {
  if (role === "auditor") return "Searching all live documents.";
  return `Searching documents open to everyone${department ? ` + ${department} documents` : ""}.`;
}

function Warnings({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="mb-3 space-y-1.5">
      {items.map((w, i) => (
        <p key={i} className="flex gap-2 rounded-md border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning">
          <Icon name="warning" size={14} className="mt-px" />
          <span>{w}</span>
        </p>
      ))}
    </div>
  );
}

const chip = "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium";

/** One line above every answer: how many sources, how many passages were skipped, and any conflict warnings. */
function TrustLine({
  sources,
  skipped,
  warnings,
  onOpen,
  noun = "source",
}: {
  sources: number;
  skipped: number;
  warnings: number;
  onOpen?: () => void;
  noun?: string; // "source" (cited in the answer) or "passage" (found, while the answer is still streaming)
}) {
  const content = (
    <>
      <span className={`${chip} ${sources ? "bg-success-bg text-success" : "bg-bg text-muted"}`}>
        <Icon name={sources ? "check" : "skip"} size={12} />
        {sources ? `${sources} ${noun}${sources > 1 ? "s" : ""}` : `No ${noun}s`}
      </span>
      {skipped > 0 && (
        <span className={`${chip} bg-held-bg text-held`}>
          <Icon name="skip" size={12} />
          {skipped} skipped
        </span>
      )}
      {warnings > 0 && (
        <span className={`${chip} bg-warning-bg text-warning`}>
          <Icon name="warning" size={12} />
          {warnings === 1 ? "1 warning" : `${warnings} warnings`}
        </span>
      )}
    </>
  );
  if (!onOpen || (sources === 0 && skipped === 0)) return <div className="mb-2 flex flex-wrap gap-1.5">{content}</div>;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="mb-2 flex flex-wrap gap-1.5 rounded-md text-left hover:opacity-80"
      title="Show sources and skipped passages"
    >
      {content}
    </button>
  );
}

/** The answer text with every [n] turned into a button that opens that source. */
function AnswerText({ text, citations, onCite }: { text: string; citations: Citation[]; onCite: (n: number) => void }) {
  const numbers = new Set(citations.map((c) => c.number));
  const parts: ReactNode[] = text.split(/(\[\d+\])/).map((part, i) => {
    const match = part.match(/^\[(\d+)\]$/);
    const n = match ? Number(match[1]) : 0;
    if (!numbers.has(n)) return part;
    return (
      <button
        key={i}
        type="button"
        onClick={() => onCite(n)}
        className="mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded bg-primary-soft px-1 align-text-top text-[11px] font-semibold text-primary hover:bg-primary hover:text-white"
        aria-label={`Source ${n}`}
      >
        {n}
      </button>
    );
  });
  return <p className="whitespace-pre-wrap leading-relaxed">{parts}</p>;
}

function AssistantMessage({ message, onOpen }: { message: ChatMessage; onOpen: (n: number | null) => void }) {
  return (
    <div className="max-w-3xl rounded-xl border border-border bg-surface px-4 py-3 text-sm">
      <TrustLine
        sources={message.citations.length}
        skipped={message.dropped.length}
        warnings={message.warnings.length}
        onOpen={() => onOpen(null)}
      />
      <Warnings items={message.warnings} />
      {message.content && <AnswerText text={message.content} citations={message.citations} onCite={onOpen} />}
      {message.error && <p className="mt-1 text-error">The assistant could not answer: {message.error}</p>}
      {message.citations.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5 border-t border-border pt-3">
          {message.citations.map((c) => (
            <button
              key={c.number}
              type="button"
              onClick={() => onOpen(c.number)}
              className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-bg px-2 py-1 text-xs hover:border-primary/40"
            >
              <span className="font-semibold text-primary">[{c.number}]</span>
              <span className="truncate">{c.doc_title || c.doc_path}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Right panel: the passages an answer used, and the ones it skipped (outdated or waiting for review). */
function SourcesPanel({
  message,
  active,
  onClose,
}: {
  message: ChatMessage;
  active: number | null;
  onClose: () => void;
}) {
  const refs = useRef<Record<number, HTMLLIElement | null>>({});
  useEffect(() => {
    if (active !== null) refs.current[active]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [active, message.id]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <h2 className="font-semibold">Sources</h2>
        <button type="button" onClick={onClose} className="rounded-md p-1 text-muted hover:bg-bg hover:text-text" aria-label="Close sources">
          <Icon name="close" />
        </button>
      </div>
      <div className="flex-1 space-y-5 overflow-y-auto p-4 text-sm">
        <section>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">Used in this answer</p>
          {message.citations.length === 0 && <p className="text-muted">This answer cites no document.</p>}
          <ul className="space-y-2">
            {message.citations.map((c) => (
              <li
                key={c.number}
                ref={(el) => {
                  refs.current[c.number] = el;
                }}
                className={`rounded-lg border p-3 ${
                  active === c.number ? "border-primary bg-primary-soft/50 ring-1 ring-primary" : "border-border bg-surface"
                }`}
              >
                <p className="font-medium">
                  <span className="text-primary">[{c.number}]</span> {c.doc_title}
                </p>
                {c.section && <p className="text-xs text-muted">{c.section}</p>}
                <p className="mt-2 whitespace-pre-wrap text-text">{c.text}</p>
                <p className="mt-2 break-all font-mono text-xs text-muted">{c.doc_path}</p>
              </li>
            ))}
          </ul>
        </section>
        {message.dropped.length > 0 && <SkippedList items={message.dropped} />}
      </div>
    </div>
  );
}

function SkippedList({ items }: { items: DroppedPassage[] }) {
  return (
    <section>
      <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">Skipped ({items.length})</p>
      <ul className="space-y-2">
        {items.map((d, i) => (
          <li key={i} className="rounded-lg border border-border bg-held-bg p-3">
            <p className="break-all font-mono text-xs text-text">
              {d.doc_path}
              {d.section ? ` · ${d.section}` : ""}
            </p>
            <p className="mt-1 text-xs text-held">{d.reason}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface StreamContext {
  passages: number;
  warnings: string[];
  dropped: DroppedPassage[];
}

export default function ChatPage() {
  const { me } = useAuth();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [streamText, setStreamText] = useState("");
  const [streamContext, setStreamContext] = useState<StreamContext | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [panel, setPanel] = useState<{ messageId: number; number: number | null } | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const loadConversations = useCallback(() => {
    api
      .conversations()
      .then(setConversations)
      .catch((e: Error) => setError(e.message));
  }, []);

  useEffect(loadConversations, [loadConversations]);
  // Braces matter: the effect must return nothing. Without them it would return what scrollIntoView
  // returns (a Promise in newer browsers), React would call it as a clean-up function and crash.
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streamText]);

  async function openConversation(id: number) {
    if (sending) return;
    setError("");
    setActiveId(id);
    setPanel(null);
    try {
      setMessages((await api.conversation(id)).messages);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function newChat() {
    if (sending) return;
    setActiveId(null);
    setMessages([]);
    setError("");
    setPanel(null);
  }

  async function removeConversation(id: number) {
    if (sending) return;
    try {
      await api.deleteConversation(id);
      if (id === activeId) newChat();
      loadConversations();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    const question = draft.trim();
    if (!question || sending) return;
    setSending(true);
    setError("");
    setDraft("");
    setStreamText("");
    setStreamContext(null);
    try {
      let id = activeId;
      if (id === null) {
        id = (await api.createConversation()).id;
        setActiveId(id);
      }
      const pending: ChatMessage = {
        id: -Date.now(),
        role: "user",
        content: question,
        citations: [],
        warnings: [],
        dropped: [],
        error: "",
        created_at: new Date().toISOString(),
      };
      setMessages((m) => [...m, pending]);

      await api.sendMessage(id, question, (event) => {
        if (event.type === "context")
          setStreamContext({ passages: event.passages, warnings: event.warnings, dropped: event.dropped });
        else if (event.type === "delta") setStreamText((t) => t + event.text);
        else if (event.type === "error") setError(event.message);
        else if (event.type === "done") {
          setMessages((m) => [...m, event.message]);
          setStreamText("");
          setStreamContext(null);
        }
      });
      loadConversations();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  }

  const panelMessage = panel ? messages.find((m) => m.id === panel.messageId) : undefined;

  return (
    <div
      className={`grid gap-4 md:grid-cols-[220px_minmax(0,1fr)] ${
        panelMessage ? "xl:grid-cols-[220px_minmax(0,1fr)_340px]" : ""
      }`}
    >
      <aside className="space-y-2">
        <button
          type="button"
          onClick={newChat}
          className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-medium text-white hover:bg-primary-hover"
        >
          <Icon name="plus" size={16} /> New chat
        </button>
        <ul className="max-h-48 space-y-0.5 overflow-y-auto text-sm md:max-h-[calc(100dvh-11rem)]">
          {conversations.map((c) => (
            <li key={c.id} className="group flex items-center gap-1">
              <button
                type="button"
                onClick={() => openConversation(c.id)}
                className={`flex-1 truncate rounded-md px-2 py-1.5 text-left ${
                  c.id === activeId ? "bg-primary-soft font-medium text-primary" : "text-text hover:bg-surface"
                }`}
                title={c.title}
              >
                {c.title || "New conversation"}
              </button>
              <button
                type="button"
                onClick={() => removeConversation(c.id)}
                className="rounded-md px-1 text-muted hover:text-error"
                aria-label={`Delete conversation ${c.title || ""}`}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section className="flex h-[calc(100dvh-6.5rem)] min-h-[480px] flex-col overflow-hidden rounded-xl border border-border bg-surface">
        <div className="flex-1 space-y-4 overflow-y-auto p-4 md:p-6">
          {messages.length === 0 && !sending && (
            <div className="mx-auto mt-10 max-w-md text-center text-sm text-muted">
              <span className="mx-auto mb-3 flex size-10 items-center justify-center rounded-full bg-primary-soft text-primary">
                <Icon name="chat" size={20} />
              </span>
              <p className="text-base font-medium text-text">Ask about company policies and processes</p>
              <p className="mt-1">
                Answers only use documents you have access to, show their sources, and warn you when documents disagree.
              </p>
              <button
                type="button"
                onClick={() => setDraft(EXAMPLE)}
                className="mt-4 rounded-full border border-border bg-bg px-3 py-1.5 text-text hover:border-primary/40"
              >
                “{EXAMPLE}”
              </button>
            </div>
          )}

          {messages.map((m) =>
            m.role === "user" ? (
              <div key={m.id} className="flex justify-end">
                <p className="max-w-2xl whitespace-pre-wrap rounded-xl bg-primary px-4 py-2 text-sm text-white">{m.content}</p>
              </div>
            ) : (
              <AssistantMessage key={m.id} message={m} onOpen={(n) => setPanel({ messageId: m.id, number: n })} />
            ),
          )}

          {sending && (
            <div className="max-w-3xl rounded-xl border border-border bg-surface px-4 py-3 text-sm">
              {streamContext && (
                <TrustLine
                  noun="passage"
                  sources={streamContext.passages}
                  skipped={streamContext.dropped.length}
                  warnings={streamContext.warnings.length}
                />
              )}
              <Warnings items={streamContext?.warnings ?? []} />
              <p className="whitespace-pre-wrap leading-relaxed">
                {streamText || <span className="text-muted">Searching the documents…</span>}
                <span className="ml-0.5 inline-block w-2 animate-pulse">▍</span>
              </p>
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        {error && <p className="border-t border-error/20 bg-error-bg px-4 py-2 text-sm text-error">{error}</p>}

        <form onSubmit={send} className="border-t border-border bg-surface p-3">
          <div className="flex gap-2">
            <label htmlFor="chat-question" className="sr-only">
              Your question
            </label>
            <input
              id="chat-question"
              className="flex-1 rounded-md border border-input-border bg-surface px-3 py-2 text-sm"
              placeholder="Type your question…"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={2000}
              disabled={sending}
            />
            <button
              type="submit"
              disabled={sending || !draft.trim()}
              className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-hover disabled:opacity-50"
            >
              Send
            </button>
          </div>
          <p className="mt-2 text-xs text-muted">{scopeText(me?.role, me?.department)}</p>
        </form>
      </section>

      {panelMessage && (
        <>
          {/* Wide screens: a third column. Smaller screens: a drawer over the page. */}
          <aside className="hidden h-[calc(100dvh-6.5rem)] overflow-hidden rounded-xl border border-border bg-surface xl:block">
            <SourcesPanel message={panelMessage} active={panel!.number} onClose={() => setPanel(null)} />
          </aside>
          <div className="fixed inset-0 z-40 xl:hidden" role="dialog" aria-modal="true" aria-label="Sources">
            <button type="button" className="absolute inset-0 bg-overlay" aria-label="Close sources" onClick={() => setPanel(null)} />
            <aside className="absolute inset-y-0 right-0 w-full max-w-sm bg-surface shadow-xl">
              <SourcesPanel message={panelMessage} active={panel!.number} onClose={() => setPanel(null)} />
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
