import { Link } from "react-router-dom";
import Logo from "../components/Logo";

export default function LoggedOutPage() {
  return (
    <div className="flex min-h-screen flex-col bg-bg">
      <header className="px-6 py-5 md:px-10">
        <Logo />
      </header>
      <main className="flex flex-1 items-center justify-center px-4 pb-16">
        <div className="w-full max-w-[420px] rounded-lg border border-border bg-surface p-6 sm:p-10">
          <div className="flex size-11 items-center justify-center rounded-full bg-primary-soft">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="stroke-primary"
              aria-hidden="true"
            >
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <path d="M16 17l5-5-5-5" />
              <path d="M21 12H9" />
            </svg>
          </div>
          <h1 className="mt-5 text-[26px] font-semibold">You're signed out</h1>
          <p className="mt-2 text-[15px] text-muted">
            Your session on this device has ended. Your chats and uploads are saved.
          </p>
          <Link
            to="/login"
            className="mt-6 flex h-11 w-full items-center justify-center rounded-md bg-primary text-[15px] font-semibold text-white hover:bg-primary-hover"
          >
            Sign in again
          </Link>
          <p className="mt-4 text-[13px] text-muted">On a shared computer, close the browser too.</p>
        </div>
      </main>
    </div>
  );
}
