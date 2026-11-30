// Kinds (contradiction / duplicate) are plain outlined grey: they say what type of finding it is, not how urgent.
const kindStyle = "border-border bg-bg text-muted";
const neutralStyle = "border-transparent bg-border text-text";

const styles: Record<string, string> = {
  high: "border-transparent bg-error-bg text-error",
  medium: "border-transparent bg-warning-bg text-warning",
  info: "border-transparent bg-primary-soft text-primary",
  contradiction: kindStyle,
  duplicate: kindStyle,
  open: neutralStyle,
  confirmed: "border-transparent bg-success-bg text-success",
  rejected: "border-transparent bg-border text-muted",
  ignored: "border-transparent bg-border text-muted",
  queued: neutralStyle,
  running: "border-transparent bg-primary-soft text-primary",
  done: "border-transparent bg-success-bg text-success",
  failed: "border-transparent bg-error-bg text-error",
};

export default function Badge({ value }: { value: string }) {
  return (
    <span className={`inline-block rounded border px-2 py-0.5 text-xs font-medium ${styles[value] ?? neutralStyle}`}>
      {value}
    </span>
  );
}
