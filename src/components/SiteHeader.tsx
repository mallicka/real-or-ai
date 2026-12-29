import Link from "next/link";
import { AuthMenuItems } from "./AuthNav";
import { MenuCloser } from "./MenuCloser";

export function Wordmark() {
  return (
    <span className="wordmark">
      Real <span className="wordmark-or">or</span> AI
    </span>
  );
}

export function SiteHeader() {
  return (
    <header className="site-header">
      <div className="site-header-inner">
        <Link href="/" className="brand" aria-label="Real or AI, home">
          <Wordmark />
        </Link>
        <nav aria-label="Main" className="site-nav">
          <Link href="/leaderboard">Leaderboard</Link>
          <Link href="/stats">Stats</Link>
          <button type="button" className="menu-button" popoverTarget="site-menu" aria-label="More">
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20">
              <path d="M3 6h14M3 10h14M3 14h14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </nav>
        <div id="site-menu" popover="auto" className="site-menu">
          <MenuCloser />
          <ul>
            <li>
              <Link href="/about">How it works</Link>
            </li>
            <li>
              <Link href="/settings">Settings</Link>
            </li>
            <AuthMenuItems />
          </ul>
        </div>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <nav aria-label="Footer">
        <Link href="/about">About</Link>
        <Link href="/credits">Credits</Link>
        <Link href="/privacy">Privacy</Link>
        <Link href="/terms">Terms</Link>
        <Link href="/report">Report</Link>
      </nav>
      <p>A new set of 10 portraits every day at 00:00 UTC.</p>
    </footer>
  );
}
