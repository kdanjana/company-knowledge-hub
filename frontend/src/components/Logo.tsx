/** App logo: two overlapping document outlines with a check mark, plus the app name. */
export default function Logo({ onDark = false }: { onDark?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-2.5 text-[17px] font-semibold ${onDark ? "text-bg" : "text-text"}`}>
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={onDark ? "stroke-accent-on-dark" : "stroke-primary"}
        aria-hidden="true"
      >
        {/* back document: only the parts not covered by the front one */}
        <path d="M9 7V3.5A1.5 1.5 0 0 1 10.5 2h8A1.5 1.5 0 0 1 20 3.5v11a1.5 1.5 0 0 1-1.5 1.5H15" />
        {/* front document */}
        <rect x="4" y="7" width="11" height="15" rx="1.5" />
        {/* check mark */}
        <path d="M7 14.5l2 2 3.5-4" />
      </svg>
      KB Conflict Auditor
    </span>
  );
}
