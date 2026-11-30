/** Admins: create, edit, lock / unlock and deactivate / reactivate employee and auditor accounts.
 * Admin accounts are listed but managed from the command line only (the API refuses changes to them). */
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../api";
import ErrorBox from "../components/ErrorBox";
import Icon from "../components/Icon";
import { pill } from "../components/FindingParts";
import type { ManagedUser, UserForm, UserPage, UserStatusFilter } from "../types";

const inputStyle = "w-full rounded-md border border-input-border bg-surface px-3 py-2 text-sm";
const selectStyle = "rounded-md border border-input-border bg-surface px-2 py-1.5 text-sm";
const PAGE_SIZE = 50; // same as the API

const STATUS_TABS: { key: UserStatusFilter; label: string }[] = [
  { key: "active", label: "Active" },
  { key: "locked", label: "Locked" },
  { key: "deactivated", label: "Deactivated" },
];

const ROLE_LABEL: Record<string, string> = { admin: "Admin", auditor: "Auditor", employee: "Employee" };

function formatTime(value: string | null): string {
  return value ? new Date(value).toLocaleString() : "Never";
}

function StatusBadge({ user }: { user: ManagedUser }) {
  if (!user.is_active) return <span className={`${pill} bg-held-bg text-held`}>Deactivated</span>;
  if (user.is_locked) {
    const detail = user.locked_by_admin
      ? "by an admin"
      : user.locked_until
        ? `until ${new Date(user.locked_until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
        : "";
    return (
      <span className={`${pill} inline-flex items-center gap-1 bg-error-bg text-error`}>
        <Icon name="lock" size={12} />
        Locked {detail}
      </span>
    );
  }
  return <span className={`${pill} bg-success-bg text-success`}>Active</span>;
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-text">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted">{hint}</span>}
    </label>
  );
}

const EMPTY_FORM: UserForm = {
  username: "",
  password: "",
  role: "employee",
  department: "",
  first_name: "",
  last_name: "",
  email: "",
};

/** Side panel to create a user (user = null) or edit one. */
function UserPanel({
  user,
  departments,
  onClose,
  onSaved,
}: {
  user: ManagedUser | null;
  departments: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const editing = user !== null;
  const [form, setForm] = useState<UserForm>(() =>
    user
      ? {
          username: user.username,
          password: "",
          role: user.role === "auditor" ? "auditor" : "employee",
          department: user.department,
          first_name: user.first_name,
          last_name: user.last_name,
          email: user.email,
        }
      : EMPTY_FORM,
  );
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const set = (key: keyof UserForm) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      if (user) {
        // Send only what changed; an empty password means "keep the current one".
        const changes: Partial<Record<keyof UserForm, string>> = {};
        for (const key of ["role", "department", "first_name", "last_name", "email"] as const) {
          if (form[key] !== user[key]) changes[key] = form[key];
        }
        if (form.password) changes.password = form.password;
        if (Object.keys(changes).length > 0) await api.updateUser(user.id, changes);
      } else {
        await api.createUser(form);
      }
      onSaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-labelledby="user-panel-title">
      <button type="button" className="absolute inset-0 bg-overlay" aria-label="Close" onClick={onClose} />
      <form
        onSubmit={submit}
        className="absolute inset-y-0 right-0 flex w-full max-w-md flex-col bg-surface shadow-xl"
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <h2 id="user-panel-title" className="text-lg font-semibold">
            {editing ? `Edit ${user.username}` : "New user"}
          </h2>
          <button type="button" onClick={onClose} className="rounded-md p-1 text-muted hover:bg-bg hover:text-text" aria-label="Close">
            <Icon name="close" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {error && <p className="rounded-md border border-error/20 bg-error-bg px-3 py-2 text-sm text-error">{error}</p>}
          <Field label="Username *" hint={editing ? "The username cannot be changed." : undefined}>
            <input
              className={`${inputStyle} ${editing ? "bg-bg text-muted" : ""}`}
              value={form.username}
              onChange={set("username")}
              required
              readOnly={editing}
              autoComplete="off"
            />
          </Field>
          <Field
            label={editing ? "New password" : "Password *"}
            hint={
              editing
                ? "Leave empty to keep the current password. A new password signs the user out everywhere."
                : "At least 8 characters, not common, not only numbers, not too similar to the username."
            }
          >
            <input
              type="password"
              className={inputStyle}
              value={form.password}
              onChange={set("password")}
              required={!editing}
              autoComplete="new-password"
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Role *">
              <select className={inputStyle} value={form.role} onChange={set("role")}>
                <option value="employee">Employee</option>
                <option value="auditor">Auditor</option>
              </select>
            </Field>
            <Field label="Department *">
              <select className={inputStyle} value={form.department} onChange={set("department")} required>
                <option value="">(choose)</option>
                {departments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="First name">
              <input className={inputStyle} value={form.first_name} onChange={set("first_name")} />
            </Field>
            <Field label="Last name">
              <input className={inputStyle} value={form.last_name} onChange={set("last_name")} />
            </Field>
          </div>
          <Field label="Email">
            <input type="email" className={inputStyle} value={form.email} onChange={set("email")} />
          </Field>
          <p className="text-xs text-muted">
            Auditors see all documents in chat and can review findings. Employees see documents open to everyone plus
            their department's.
          </p>
        </div>

        <div className="flex justify-end gap-2 border-t border-border px-5 py-3">
          <button type="button" onClick={onClose} className="rounded-md border border-input-border px-4 py-2 text-sm font-medium hover:bg-bg">
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-hover disabled:opacity-50"
          >
            {saving ? "Saving…" : editing ? "Save changes" : "Create user"}
          </button>
        </div>
      </form>
    </div>
  );
}

export default function UsersPage() {
  const [status, setStatus] = useState<UserStatusFilter>("active");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState(""); // search text, applied 300 ms after typing stops
  const [role, setRole] = useState("");
  const [department, setDepartment] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<UserPage | null>(null);
  const [departments, setDepartments] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  const [panel, setPanel] = useState<{ user: ManagedUser | null } | null>(null);

  useEffect(() => {
    api
      .standards()
      .then((s) => setDepartments(s.owners)) // owners = the company's departments (kb/standards.py)
      .catch((e: Error) => setError(e.message));
  }, []);

  // A new filter starts again on page 1.
  const filter = <T,>(setter: (v: T) => void) => (value: T) => {
    setter(value);
    setPage(1);
  };

  useEffect(() => {
    const timer = setTimeout(() => filter(setQuery)(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  // Only the answer to the latest request is shown (an older, slower one must not overwrite it).
  const latest = useRef(0);
  const load = useCallback(() => {
    const id = ++latest.current;
    api
      .users({ status, search: query, role, department, page: String(page) })
      .then((d) => {
        if (id !== latest.current) return;
        setData(d);
        setError("");
      })
      .catch((e: Error) => id === latest.current && setError(e.message));
  }, [status, query, role, department, page]);
  useEffect(load, [load]);

  async function act(user: ManagedUser, action: "lock" | "unlock" | "deactivate" | "reactivate") {
    const questions = {
      lock: `Lock ${user.username}? They are signed out everywhere and cannot sign in until unlocked.`,
      deactivate: `Deactivate ${user.username}? They can no longer sign in. Their conversations, uploads and decisions are kept.`,
      unlock: "",
      reactivate: "",
    };
    if (questions[action] && !window.confirm(questions[action])) return;
    setBusy(user.id);
    try {
      const calls = { lock: api.lockUser, unlock: api.unlockUser, deactivate: api.deactivateUser, reactivate: api.reactivateUser };
      await calls[action](user.id);
      load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const pages = data ? Math.max(1, Math.ceil(data.count / PAGE_SIZE)) : 1;
  const linkButton = "rounded-md px-2 py-1 text-sm font-medium hover:bg-bg disabled:opacity-50";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-text">Users</h1>
          <p className="mt-1 text-sm text-muted">Employee and auditor accounts. Every change is logged with who made it.</p>
        </div>
        <button
          type="button"
          onClick={() => setPanel({ user: null })}
          className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-white hover:bg-primary-hover"
        >
          <Icon name="plus" size={16} />
          New user
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-lg border border-border bg-surface p-0.5" role="group" aria-label="Status">
          {STATUS_TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              aria-pressed={status === t.key}
              onClick={() => filter(setStatus)(t.key)}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${
                status === t.key ? "bg-text text-white" : "text-muted hover:text-text"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <label className="min-w-48 flex-1">
          <span className="sr-only">Search</span>
          <input
            type="search"
            className={`${selectStyle} w-full`}
            placeholder="Search username or name…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <label>
          <span className="sr-only">Role</span>
          <select className={selectStyle} value={role} onChange={(e) => filter(setRole)(e.target.value)}>
            <option value="">All roles</option>
            <option value="employee">Employee</option>
            <option value="auditor">Auditor</option>
            <option value="admin">Admin</option>
          </select>
        </label>
        <label>
          <span className="sr-only">Department</span>
          <select className={selectStyle} value={department} onChange={(e) => filter(setDepartment)(e.target.value)}>
            <option value="">All departments</option>
            {departments.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error && <ErrorBox message={error} />}

      <div className="overflow-x-auto rounded-xl border border-border bg-surface">
        <table className="w-full text-left text-sm">
          <thead className="bg-bg text-xs uppercase text-muted">
            <tr>
              <th className="px-4 py-2.5">User</th>
              <th className="px-4 py-2.5">Role</th>
              <th className="px-4 py-2.5">Department</th>
              <th className="px-4 py-2.5">Status</th>
              <th className="px-4 py-2.5">Last sign-in</th>
              <th className="px-4 py-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {!data && !error && (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-muted">
                  Loading…
                </td>
              </tr>
            )}
            {data?.results.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-muted">
                  No users match these filters.
                </td>
              </tr>
            )}
            {data?.results.map((u) => {
              const isAdmin = u.role === "admin";
              return (
                <tr key={u.id} className="border-t border-border align-middle">
                  <td className="px-4 py-3">
                    <p className="font-medium">{u.full_name || u.username}</p>
                    <p className="text-xs text-muted">
                      {u.full_name ? u.username : ""}
                      {u.full_name && u.email ? " · " : ""}
                      {u.email}
                    </p>
                  </td>
                  <td className="px-4 py-3">{ROLE_LABEL[u.role] ?? u.role}</td>
                  <td className="px-4 py-3">{u.department || <span className="text-muted">—</span>}</td>
                  <td className="px-4 py-3">
                    <StatusBadge user={u} />
                    {u.is_active && u.failed_login_count > 0 && (
                      <p className="mt-1 text-xs text-muted">{u.failed_login_count} failed sign-in(s)</p>
                    )}
                  </td>
                  <td className="px-4 py-3 text-muted">{formatTime(u.last_login)}</td>
                  <td className="px-4 py-3">
                    {isAdmin ? (
                      <p className="text-right text-xs text-muted">Managed from the command line</p>
                    ) : (
                      <div className="flex flex-wrap justify-end gap-1">
                        {u.is_active && (
                          <button type="button" className={`${linkButton} text-primary`} onClick={() => setPanel({ user: u })}>
                            Edit
                          </button>
                        )}
                        {u.is_active && (
                          <button
                            type="button"
                            disabled={busy === u.id}
                            className={`${linkButton} text-text`}
                            onClick={() => act(u, u.is_locked ? "unlock" : "lock")}
                          >
                            {u.is_locked ? "Unlock" : "Lock"}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy === u.id}
                          className={`${linkButton} ${u.is_active ? "text-error" : "text-success"}`}
                          onClick={() => act(u, u.is_active ? "deactivate" : "reactivate")}
                        >
                          {u.is_active ? "Deactivate" : "Reactivate"}
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {data && data.count > PAGE_SIZE && (
        <div className="flex items-center justify-between text-sm text-muted">
          <span>
            {data.count} users · page {page} of {pages}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={!data.previous}
              onClick={() => setPage((p) => p - 1)}
              className="rounded-md border border-input-border bg-surface px-3 py-1.5 hover:bg-bg disabled:opacity-50"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={!data.next}
              onClick={() => setPage((p) => p + 1)}
              className="rounded-md border border-input-border bg-surface px-3 py-1.5 hover:bg-bg disabled:opacity-50"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {panel && (
        <UserPanel
          user={panel.user}
          departments={departments}
          onClose={() => setPanel(null)}
          onSaved={() => {
            setPanel(null);
            load();
          }}
        />
      )}
    </div>
  );
}
