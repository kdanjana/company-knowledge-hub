import type { FeedbackChoice } from "../types";

interface Button {
  choice: FeedbackChoice;
  label: string;
  style: string;
  key: string; // keyboard shortcut (Findings inbox)
}

const base = "inline-flex items-center gap-2 rounded-md border px-4 py-2 text-sm font-semibold disabled:opacity-50";
const filled = "border-primary bg-primary text-white hover:bg-primary-hover";
const orangeOutline = "border-conflict-border bg-surface text-conflict hover:bg-conflict-bg";
const outline = "border-input-border bg-surface text-text hover:bg-bg";
const plain = "border-transparent font-medium text-muted hover:bg-bg hover:text-text";

type Kind = "contradiction" | "duplicate";

/** The decision a keyboard key stands for (A / B for a contradiction, R for a duplicate, N, I), or null. */
export function choiceForKey(key: string, kind: Kind): FeedbackChoice | null {
  const k = key.toLowerCase();
  if (kind === "contradiction" && (k === "a" || k === "b")) return { decision: "real", winner: k };
  if (kind === "duplicate" && k === "r") return { decision: "real" };
  if (k === "n") return { decision: "not_conflict" };
  if (k === "i") return { decision: "ignore" };
  return null;
}

// "Keep A" / "Keep B" = a real conflict AND which side is right. The decision is remembered
// for the same two texts in later audits, and the chat stops using the other side.
// `suggested`: the side the audit suggests; its button comes first and is filled.
// `shortcuts`: show the keyboard key on each button (the Findings inbox listens for them).
export default function FeedbackButtons({
  onSend,
  kind,
  disabled,
  suggested = "",
  shortcuts = false,
}: {
  onSend: (choice: FeedbackChoice) => void;
  kind: Kind;
  disabled?: boolean;
  suggested?: "a" | "b" | "";
  shortcuts?: boolean;
}) {
  const buttons: Button[] = [];
  if (kind === "contradiction") {
    const sides: ("a" | "b")[] = suggested === "b" ? ["b", "a"] : ["a", "b"];
    for (const side of sides) {
      buttons.push({
        choice: { decision: "real", winner: side },
        label: `Keep ${side.toUpperCase()}`,
        style: !suggested ? outline : side === suggested ? filled : orangeOutline,
        key: side.toUpperCase(),
      });
    }
  } else {
    // For a duplicate there is no side to pick: "Real" only confirms it.
    buttons.push({ choice: { decision: "real" }, label: "Real", style: outline, key: "R" });
  }
  buttons.push({ choice: { decision: "not_conflict" }, label: "Not a conflict", style: plain, key: "N" });
  buttons.push({ choice: { decision: "ignore" }, label: "Ignore", style: plain, key: "I" });

  return (
    <div className="flex flex-wrap gap-2">
      {buttons.map((b) => (
        <button
          key={b.label}
          type="button"
          disabled={disabled}
          onClick={() => onSend(b.choice)}
          className={`${base} ${b.style}`}
          aria-keyshortcuts={shortcuts ? b.key : undefined}
        >
          {b.label}
          {shortcuts && <kbd>{b.key}</kbd>}
        </button>
      ))}
    </div>
  );
}
