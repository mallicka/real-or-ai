import type { Metadata } from "next";
import { SettingsClient } from "./SettingsClient";

export const metadata: Metadata = { title: "Settings", robots: { index: false } };

export default function SettingsPage() {
  return (
    <div className="page">
      <div className="page-head">
        <h1 className="display-lg">Settings</h1>
      </div>
      <SettingsClient />
    </div>
  );
}
