import { useState, type FormEvent } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth";
import Logo from "../components/Logo";

const inputStyle = "mt-1.5 h-11 w-full rounded-md border border-input-border bg-surface px-3 text-[15px]";

export default function LoginPage() {
  const { me, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from ?? "/";

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (me?.authenticated) return <Navigate to={from} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await login(username, password);
      navigate(from, { replace: true });  //This redirects the user to the page they originally wanted to visit.
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid min-h-screen md:grid-cols-2">
      <section className="flex flex-col justify-between gap-12 bg-panel-dark px-6 py-10 text-bg md:px-16 md:py-14">
        <Logo onDark />

        <div className="max-w-[460px]">
          <p className="text-[30px] font-semibold leading-tight tracking-tight md:text-[38px]">
            Answers from your company documents, checked for conflicts first.
          </p>
          <div className="mt-8 space-y-2 font-mono text-[13px]">
            <div className="flex items-center justify-between gap-4 rounded-md border border-gray-700 px-3 py-2 text-gray-400">
              <span className="line-through">refund-policy-2023.md</span>
              <span>7 days</span>
            </div>
            <div className="flex items-center justify-between gap-4 rounded-md border border-accent-on-dark px-3 py-2 text-bg">
              <span>refund-policy-2025.md</span>
              <span>3 days</span>
            </div>
            <p className="pt-1 text-accent-on-dark">→ chat uses the 2025 version</p>
          </div>
        </div>

        <p className="text-[13px] text-gray-400">QuickBite internal tool</p>
      </section>

      <main className="flex items-center justify-center bg-bg px-4 py-12">
        <form onSubmit={submit} className="flex w-full max-w-[380px] flex-col gap-5">
          <div>
            <h1 className="text-[26px] font-semibold">Sign in</h1>
            <p className="mt-1 text-[15px] text-muted">Use the account your admin gave you.</p>
          </div>

          <div>
            <label htmlFor="username" className="block text-sm font-medium">
              Username
            </label>
            <input
              id="username"
              className={inputStyle}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
            />
          </div>

          <div>
            <label htmlFor="password" className="block text-sm font-medium">
              Password
            </label>
            <input
              id="password"
              type="password"
              className={inputStyle}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </div>

          {error && (
            <p role="alert" className="rounded-md bg-error-bg px-3 py-2.5 text-sm text-error">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="h-11 w-full rounded-md bg-primary text-[15px] font-semibold text-white hover:bg-primary-hover disabled:opacity-60"
          >
            {busy ? "Signing in…" : "Sign in"}
          </button>

          <p className="text-[13px] text-muted">
            After 5 wrong passwords the account locks for 30 minutes. Forgot your password? Ask your admin.
          </p>
        </form>
      </main>
    </div>
  );
}
