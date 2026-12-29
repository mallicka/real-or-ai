import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Privacy" };

export default function PrivacyPage() {
  return (
    <div className="page">
      <div className="page-head">
        <h1 className="display-lg">Privacy</h1>
        <p>We collect as little as we can to run a fair daily game.</p>
      </div>
      <div className="prose">
        <h2>Playing without an account</h2>
        <ul>
          <li>
            When you press Play, we set one first-party cookie with a random device ID. It lets you resume a round and
            keeps your streak and stats on this device. It isn&apos;t used for advertising or shared with anyone.
          </li>
          <li>We store your guesses, score, time and the random handle you appear under on the leaderboard.</li>
          <li>
            To stop abuse, we keep a <strong>hashed</strong> version of your IP address and browser user-agent. The IP
            hash uses a salt that changes daily, so it can&apos;t be linked across days or turned back into your IP.
          </li>
        </ul>

        <h2>Logging in</h2>
        <ul>
          <li>
            Login is optional. If you log in, we use your email address only to send you a one-time code and to
            identify your account. Login is handled by Neon Auth.
          </li>
          <li>We never send marketing email and never sell or share your email.</li>
          <li>An optional display name you choose is shown on the leaderboard.</li>
        </ul>

        <h2>Analytics</h2>
        <p>
          There are no third-party ad trackers. We may use cookieless, aggregate analytics (page views and a few game
          events such as starting and finishing a round) to see how the game is doing. Your answers aren&apos;t part
          of them.
        </p>

        <h2>Deleting your data</h2>
        <ul>
          <li>
            Logged in: delete your account in <Link href="/settings">Settings</Link>. This removes your profile, plays,
            streak and leaderboard entries. Your sign-in email record is held by our login provider and may not be
            removed automatically; if it isn&apos;t, Settings tells you, and you can ask us to remove it through the{" "}
            <Link href="/report">report page</Link> (choose &quot;Something else&quot; and include your email).
          </li>
          <li>
            Anonymous: use &quot;Reset this device&apos;s data&quot; in <Link href="/settings">Settings</Link>. Do this
            before clearing your cookies: clearing cookies alone doesn&apos;t delete your plays or leaderboard entries,
            and removes the device ID we need to find them.
          </li>
        </ul>

        <h2>Reports</h2>
        <p>
          If you send an image report, we store what you write and, if you provide it, your email so we can follow up.
        </p>
      </div>
    </div>
  );
}
