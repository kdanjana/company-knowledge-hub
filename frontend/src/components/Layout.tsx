import { useEffect, useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth";
import { AuditStatusProvider, RunChip } from "./AuditStatus";
import Icon from "./Icon";
import Sidebar from "./Sidebar";

const ROLE_LABEL = { admin: "Admin", auditor: "Auditor", employee: "Employee" } as const;

/** App shell: left sidebar (a drawer on small screens), top bar, page content. */
export default function Layout() {
  const { me, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);

  // Close the drawer when the page changes (e.g. browser back button).
  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  async function signOut() {
    await logout();
    navigate("/logged-out", { replace: true });
  }

  return (
    <AuditStatusProvider>
      <div className="min-h-screen bg-bg text-text md:grid md:grid-cols-[240px_minmax(0,1fr)]">
        <aside className="sticky top-0 hidden h-screen border-r border-border bg-sidebar md:block">
          <Sidebar />
        </aside>

        {menuOpen && (
          <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal="true" aria-label="Menu">
            <button
              type="button"
              className="absolute inset-0 bg-overlay"
              aria-label="Close menu"
              onClick={() => setMenuOpen(false)}
            />
            <aside className="relative h-full w-64 max-w-[85vw] border-r border-border bg-sidebar shadow-xl">
              <Sidebar onNavigate={() => setMenuOpen(false)} />
            </aside>
          </div>
        )}

        <div className="flex min-w-0 flex-col">
          <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-border bg-surface/95 px-4 backdrop-blur md:px-6">
            <button
              type="button"
              className="-ml-1 rounded-md p-1.5 text-muted hover:bg-bg hover:text-text md:hidden"
              onClick={() => setMenuOpen(true)}
              aria-label="Open menu"
            >
              <Icon name="menu" size={20} />
            </button>
            <RunChip />
            <div className="ml-auto flex items-center gap-3 text-sm">
              <div className="hidden text-right leading-tight sm:block">
                <p className="font-medium text-text">{me?.full_name || me?.username}</p>
                <p className="text-xs text-muted">
                  {me?.role ? ROLE_LABEL[me.role] : ""}
                  {me?.department ? ` · ${me.department}` : ""}
                </p>
              </div>
              <button
                type="button"
                onClick={signOut}
                className="rounded-md border border-input-border bg-surface px-3 py-1.5 font-medium text-text hover:bg-bg"
              >
                Sign out
              </button>
            </div>
          </header>
          <main className="flex-1 px-4 py-6 md:px-8">
            <div className="mx-auto max-w-7xl">
              <Outlet />
            </div>
          </main>
        </div>
      </div>
    </AuditStatusProvider>
  );
}
