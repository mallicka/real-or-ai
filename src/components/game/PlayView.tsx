"use client";

import { useEffect, useRef, useState } from "react";
import type { ImageDTO, Label } from "@/lib/api-types";

export type PlayState = {
  token: string;
  puzzleNumber: number;
  puzzleDate: string;
  itemCount: number;
  /** Position (0-based) of the portrait being guessed now. */
  next: number;
  answered: number;
  items: Record<number, ImageDTO>;
};

const REAL_KEYS = new Set(["r", "R", "ArrowLeft"]);
const AI_KEYS = new Set(["a", "A", "ArrowRight"]);

export function PlayView({
  play,
  busy,
  notice,
  onGuess,
}: {
  play: PlayState;
  busy: Label | null;
  notice: string | null;
  onGuess: (g: Label) => void;
}) {
  const current = play.items[play.next];
  const [pressed, setPressed] = useState<Label | null>(null);
  const guessRef = useRef(onGuess);
  useEffect(() => {
    guessRef.current = onGuess;
  }, [onGuess]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const g: Label | null = REAL_KEYS.has(e.key) ? "real" : AI_KEYS.has(e.key) ? "ai" : null;
      if (!g) return;
      e.preventDefault();
      setPressed(g);
      window.setTimeout(() => setPressed(null), 160);
      guessRef.current(g);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const n = play.next + 1;
  const disabled = busy !== null;

  return (
    <section className="play" aria-label={`Real or AI #${play.puzzleNumber}`}>
      <div className="play-top" data-testid="progress">
        <p className="play-count" aria-label={`Portrait ${n} of ${play.itemCount}`}>
          <span className="tabular">{n}</span>
          <span className="play-count-sep"> / </span>
          <span className="tabular">{play.itemCount}</span>
        </p>
        <ol className="dots" aria-hidden="true">
          {Array.from({ length: play.itemCount }, (_, i) => (
            <li key={i} className={i < play.answered ? "dot is-done" : i === play.next ? "dot is-now" : "dot"} />
          ))}
        </ol>
      </div>

      <div className="frame-wrap">
        {current ? (
          <figure className={`frame${busy ? " is-locking" : ""}`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              key={current.position}
              src={current.url}
              width={current.width}
              height={current.height}
              alt={`Portrait ${n} of ${play.itemCount}`}
              decoding="async"
              fetchPriority="high"
              draggable={false}
            />
          </figure>
        ) : (
          <div className="frame frame-missing">Loading…</div>
        )}
      </div>

      <div className="guess-row">
        <button
          type="button"
          className={`guess guess-real${busy === "real" || pressed === "real" ? " is-pressed" : ""}`}
          data-testid="guess-real"
          onClick={() => onGuess("real")}
          disabled={disabled}
          aria-keyshortcuts="R ArrowLeft"
        >
          <span className="guess-label">
            <span aria-hidden="true">📷 </span>Real photo
          </span>
          <kbd className="guess-kbd" aria-hidden="true">
            R
          </kbd>
        </button>
        <button
          type="button"
          className={`guess guess-ai${busy === "ai" || pressed === "ai" ? " is-pressed" : ""}`}
          data-testid="guess-ai"
          onClick={() => onGuess("ai")}
          disabled={disabled}
          aria-keyshortcuts="A ArrowRight"
        >
          <span className="guess-label">
            <span aria-hidden="true">🤖 </span>AI
          </span>
          <kbd className="guess-kbd" aria-hidden="true">
            A
          </kbd>
        </button>
      </div>
      {notice ? (
        <p className="notice play-notice" role="alert">
          {notice}
        </p>
      ) : (
        <p className="play-hint">No take-backs. Answers are revealed after all {play.itemCount}.</p>
      )}
    </section>
  );
}
