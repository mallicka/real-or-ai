"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type {
  CurrentPlayDTO,
  GuessResponseDTO,
  ImageDTO,
  InProgressDTO,
  Label,
  PuzzleStatusDTO,
  ResultDTO,
} from "@/lib/api-types";
import { track } from "../Analytics";
import { api, errorMessage } from "../client/fetcher";
import { formatPuzzleDate } from "../client/format";
import { PlayView, type PlayState } from "./PlayView";
import { ResultsView } from "./ResultsView";

type AvailablePuzzle = Extract<PuzzleStatusDTO, { status: "available" }>;

type State =
  | { k: "loading" }
  | { k: "offline"; message: string }
  | { k: "unavailable" }
  | { k: "none"; puzzle: AvailablePuzzle }
  | { k: "playing"; play: PlayState }
  | { k: "closed" }
  | { k: "results"; result: ResultDTO; fresh: boolean };

function preload(items: ImageDTO[], current: number) {
  for (const it of items) {
    if (it.position === current) continue;
    const img = new Image();
    img.decoding = "async";
    img.src = it.url;
  }
}

function fromInProgress(p: InProgressDTO): PlayState {
  const items: Record<number, ImageDTO> = {};
  for (const it of p.items) items[it.position] = it;
  preload(p.items, p.next_position);
  return {
    token: p.token,
    puzzleNumber: p.puzzle_number,
    puzzleDate: p.puzzle_date,
    itemCount: p.item_count,
    next: p.next_position,
    answered: p.guesses.length,
    items,
  };
}

/** `aside` is decorative, shown beside the intro on wide screens only (hidden from AT). */
export function GameIsland({ intro, aside }: { intro: ReactNode; aside?: ReactNode }) {
  const [state, setState] = useState<State>({ k: "loading" });
  const [busy, setBusy] = useState<Label | null>(null);
  const [starting, setStarting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const busyRef = useRef(false);

  const apply = useCallback((d: CurrentPlayDTO | { status: "unavailable" }, fresh = false) => {
    switch (d.status) {
      case "unavailable":
        return setState({ k: "unavailable" });
      case "none":
        return setState({ k: "none", puzzle: d.puzzle });
      case "in_progress":
        return setState({ k: "playing", play: fromInProgress(d) });
      case "complete":
        return setState({ k: "results", result: d, fresh });
    }
  }, []);

  const loadCurrent = useCallback(async () => {
    const r = await api<CurrentPlayDTO>("/api/play/current");
    if (r.ok) apply(r.data);
    else if (r.status === 503) setState({ k: "unavailable" });
    else setState({ k: "offline", message: errorMessage(r, "We couldn't load today's puzzle.") });
  }, [apply]);

  useEffect(() => {
    // Initial fetch of the player's state; puzzle data is never embedded in server HTML.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadCurrent();
  }, [loadCurrent]);

  // Move focus into the game when the view changes so keyboard and screen reader users follow along.
  const viewKey = state.k;
  const regionRef = useRef<HTMLDivElement>(null);
  const firstView = useRef(true);
  useEffect(() => {
    if (firstView.current) {
      firstView.current = false;
      return;
    }
    if (viewKey === "results") {
      regionRef.current?.querySelector<HTMLElement>("[data-focus-target]")?.focus({ preventScroll: false });
      window.scrollTo({ top: 0 });
    }
  }, [viewKey]);

  const start = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setStarting(true);
    setNotice(null);
    const r = await api<InProgressDTO | ResultDTO | { status: "unavailable" }>("/api/play/start", {
      method: "POST",
      body: {},
    });
    busyRef.current = false;
    setStarting(false);
    if (r.ok) {
      if (r.data.status === "in_progress") {
        track("play_start");
        setAnnounce(`Portrait ${r.data.next_position + 1} of ${r.data.item_count}.`);
      }
      apply(r.data);
    } else if (r.status === 410) setState({ k: "closed" });
    else setNotice(errorMessage(r, "Couldn't start the game. Try again."));
  };

  const guess = async (g: Label) => {
    if (state.k !== "playing" || busyRef.current) return;
    const play = state.play;
    busyRef.current = true;
    setBusy(g);
    setNotice(null);
    const position = play.next;
    const r = await api<GuessResponseDTO>("/api/play/guess", {
      method: "POST",
      body: { token: play.token, position, guess: g },
    });
    busyRef.current = false;
    setBusy(null);
    if (r.ok) {
      const d = r.data;
      if (d.status === "complete") {
        track("play_complete", { score: d.score });
        setAnnounce(`Locked in. All ${d.item_count} guesses done. You scored ${d.score} out of ${d.item_count}.`);
        setState({ k: "results", result: d, fresh: true });
        return;
      }
      const items = { ...play.items };
      for (const it of d.items) items[it.position] = it;
      preload(d.items, d.next_position);
      setAnnounce(
        `Locked in: ${g === "real" ? "real photo" : "AI"}. Portrait ${d.next_position + 1} of ${play.itemCount}.`,
      );
      setState({ k: "playing", play: { ...play, items, next: d.next_position, answered: d.next_position } });
      return;
    }
    if (r.status === 409 || r.status === 401) {
      await loadCurrent();
      return;
    }
    if (r.status === 410) return setState({ k: "closed" });
    setNotice(errorMessage(r, "That guess didn't go through. Try again."));
  };

  const showIntro = state.k === "loading" || state.k === "none" || state.k === "unavailable" || state.k === "offline";

  return (
    <div ref={regionRef} className={`game game--${state.k}`}>
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announce}
      </p>
      {showIntro ? (
        <div className="home-hero">
          {intro}
          <div className="cta-zone">
            <CtaArea state={state} starting={starting} onStart={start} onRetry={loadCurrent} />
            {notice ? (
              <p className="notice" role="alert">
                {notice}
              </p>
            ) : null}
          </div>
          {aside ? (
            <div className="home-aside" aria-hidden="true">
              {aside}
            </div>
          ) : null}
        </div>
      ) : null}
      {state.k === "playing" ? (
        <PlayView play={state.play} busy={busy} notice={notice} onGuess={guess} />
      ) : null}
      {state.k === "closed" ? (
        <div className="panel state-panel">
          <h1 className="display-md">This puzzle has closed</h1>
          <p>The day ended before your round was finished. A fresh set of portraits is waiting.</p>
          <button type="button" className="btn btn-primary" onClick={() => location.reload()}>
            Load today&apos;s puzzle
          </button>
        </div>
      ) : null}
      {state.k === "results" ? <ResultsView result={state.result} fresh={state.fresh} /> : null}
    </div>
  );
}

function CtaArea({
  state,
  starting,
  onStart,
  onRetry,
}: {
  state: State;
  starting: boolean;
  onStart: () => void;
  onRetry: () => void;
}) {
  if (state.k === "loading") {
    return (
      <div className="cta-skeleton" aria-hidden="true">
        <span />
      </div>
    );
  }
  if (state.k === "unavailable") {
    return (
      <div className="state-inline">
        <p className="state-title">Today&apos;s puzzle is being prepared.</p>
        <p>Check back soon. New portraits drop every day at 00:00 UTC.</p>
      </div>
    );
  }
  if (state.k === "offline") {
    return (
      <div className="state-inline">
        <p className="state-title">{state.message}</p>
        <button type="button" className="btn btn-ghost" onClick={onRetry}>
          Try again
        </button>
      </div>
    );
  }
  if (state.k === "none") {
    return (
      <>
        <button
          type="button"
          className="btn btn-primary btn-xl"
          data-testid="start-game"
          onClick={onStart}
          disabled={starting}
          aria-busy={starting}
        >
          {starting ? "Starting…" : "Play today\u2019s puzzle"}
        </button>
        <p className="cta-meta">
          Real or AI #{state.puzzle.puzzle_number} · {formatPuzzleDate(state.puzzle.puzzle_date)} · one try per day
        </p>
      </>
    );
  }
  return null;
}
