"use client";

import { useEffect, useRef, useState } from "react";
import { track } from "../Analytics";
import { applyContrast, getFlag, PREF_HIGH_CONTRAST } from "../client/prefs";

export function ShareBlock({ text }: { text: string }) {
  const [hc, setHc] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const preRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    // localStorage preference is only readable after mount
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setHc(getFlag(PREF_HIGH_CONTRAST));
    return () => window.clearTimeout(timer.current);
  }, []);

  const shareText = applyContrast(text, hc);

  const flash = (msg: string) => {
    window.clearTimeout(timer.current);
    setToast(msg);
    timer.current = window.setTimeout(() => setToast(null), 2200);
  };

  const share = async () => {
    track("share_click");
    const coarse = window.matchMedia("(pointer: coarse)").matches;
    if (coarse && typeof navigator.share === "function") {
      try {
        await navigator.share({ text: shareText });
        return;
      } catch (err) {
        if ((err as DOMException)?.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(shareText);
      flash("Copied!");
    } catch {
      const pre = preRef.current;
      if (pre) {
        const range = document.createRange();
        range.selectNodeContents(pre);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
      flash("Text selected. Copy it to share.");
    }
  };

  return (
    <div className="share">
      <pre className="share-text" data-testid="share-text" ref={preRef}>
        {shareText}
      </pre>
      <button type="button" className="btn btn-primary btn-lg share-button" data-testid="share-button" onClick={share}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none">
          <path
            d="M10 3v10M10 3 6.5 6.5M10 3l3.5 3.5M4 11v4.5A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5V11"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        Share result
      </button>
      <p className="toast" role="status" aria-live="polite" data-show={toast ? "" : undefined}>
        {toast}
      </p>
    </div>
  );
}
