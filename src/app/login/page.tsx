import type { Metadata } from "next";
import { LoginClient } from "./LoginClient";

export const metadata: Metadata = { title: "Log in", robots: { index: false } };

export default function LoginPage() {
  return (
    <div className="page">
      <div className="page-head">
        <h1 className="display-lg">Save your streak</h1>
        <p>Log in with your email to keep your streak and stats on every device. Playing stays free and anonymous.</p>
      </div>
      <LoginClient />
    </div>
  );
}
