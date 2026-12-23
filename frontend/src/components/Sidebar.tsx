/** Left navigation, grouped by what people come to do. Each group is shown only to the roles that can use it. */
import { NavLink } from "react-router-dom";
import { useAuth } from "../auth";
import type { Me } from "../types";
import { useAuditStatus } from "./AuditStatus";
import Icon, { type IconName } from "./Icon";
import Logo from "./Logo";

interface Item {
  to: string;
  label: string;
  icon: IconName;
  count?: "findings" | "approvals";
}

interface Group {
  title: string;
  show: (me: Me | null) => boolean;
  items: Item[];
}

const isAuditor = (me: Me | null) => me?.role === "auditor";

const GROUPS: Group[] = [
   { title: "Ask", show: (me) => !isAuditor(me), items: [{ to: "/chat", label: "Chat", icon: "chat" }] },
   { title: "Contribute", show: (me) => !isAuditor(me), items: [{ to: "/upload", label: "Upload", icon: "upload" }] },
  {
    title: "Audit",
    show: isAuditor,
    items: [
      // { to: "/overview", label: "Overview", icon: "overview" },
      // { to: "/findings", label: "Findings", icon: "inbox", count: "findings" },
      { to: "/documents", label: "Documents", icon: "documents", count: "approvals" },
      // { to: "/runs", label: "Runs", icon: "runs" },
      // { to: "/evaluation", label: "Evaluation", icon: "evaluation" },
    ],
  },
  {
    title: "Admin",
    show: (me) => !!me?.can_manage_users,
    items: [{ to: "/users", label: "Users", icon: "users" }],
  },
];

const COUNT_HINT = { findings: "open findings", approvals: "versions waiting for approval" };

export default function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { me } = useAuth();
  const status = useAuditStatus();
  const counts = { findings: status.openFindings, approvals: status.awaitingApproval };

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 shrink-0 items-center border-b border-border px-4">
        <Logo />
      </div>
      <nav aria-label="Main" className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
        {GROUPS.filter((g) => g.show(me)).map((group) => (
          <div key={group.title}>
            <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">{group.title}</p>
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const count = item.count ? counts[item.count] : null;
                return (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      onClick={onNavigate}
                      className={({ isActive }) =>
                        `flex items-center gap-3 rounded-md px-3 py-2 text-sm ${
                          isActive ? "bg-primary-soft font-medium text-primary" : "text-muted hover:bg-bg hover:text-text"
                        }`
                      }
                    >
                      <Icon name={item.icon} />
                      <span className="flex-1">{item.label}</span>
                      {item.count && !!count && (
                        <span
                          className="rounded-full bg-warning-bg px-2 py-0.5 text-xs font-semibold text-warning"
                          title={`${count} ${COUNT_HINT[item.count]}`}
                        >
                          {count}
                          <span className="sr-only"> {COUNT_HINT[item.count]}</span>
                        </span>
                      )}
                    </NavLink>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
    </div>
  );
}
