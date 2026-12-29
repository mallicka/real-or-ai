import type { ReactNode } from "react";

/* Shared pieces for next/og cards. Satori supports a subset of CSS: flexbox only, inline styles. */

export const OG_SIZE = { width: 1200, height: 630 };

const C = {
  bg: "#12100e",
  ink: "#f3ede4",
  ink2: "#c3b9ac",
  ink3: "#9a9083",
  accent: "#ffb547",
  ok: "#2f7d45",
  bad: "#b8402f",
};

function Brand() {
  return (
    <div style={{ display: "flex", alignItems: "baseline", fontSize: 44, fontWeight: 800, letterSpacing: -1.5 }}>
      <span>Real</span>
      <span style={{ color: C.accent, fontWeight: 400, margin: "0 14px" }}>or</span>
      <span>AI</span>
    </div>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: "64px 72px",
        background: `radial-gradient(circle at 50% 0%, #3a2614 0%, ${C.bg} 65%)`,
        color: C.ink,
      }}
    >
      {children}
    </div>
  );
}

export function GenericCard() {
  return (
    <Frame>
      <Brand />
      <div style={{ display: "flex", flexDirection: "column" }}>
        <div style={{ fontSize: 104, fontWeight: 800, lineHeight: 1, letterSpacing: -4 }}>10 faces.</div>
        <div style={{ fontSize: 104, fontWeight: 800, lineHeight: 1, letterSpacing: -4, color: C.ink2 }}>
          5 real. 5 AI.
        </div>
        <div style={{ fontSize: 48, fontWeight: 600, color: C.accent, marginTop: 28 }}>Can you tell?</div>
      </div>
      <div style={{ display: "flex", gap: 12 }}>
        {Array.from({ length: 10 }, (_, i) => (
          <div
            key={i}
            style={{ width: 52, height: 52, borderRadius: 10, border: `3px solid ${i % 3 === 0 ? C.accent : "#5a5148"}` }}
          />
        ))}
      </div>
    </Frame>
  );
}

/** Check or cross drawn as SVG paths so correctness isn't conveyed by colour alone (no font glyphs needed). */
function Mark({ ok }: { ok: boolean }) {
  return (
    <svg width="32" height="32" viewBox="0 0 24 24">
      <path
        d={ok ? "M4 12.5l5 5L20 6.5" : "M6 6l12 12M18 6L6 18"}
        fill="none"
        stroke={C.ink}
        strokeWidth="3.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ScoreCard({
  number,
  score,
  total,
  time,
  grid,
  handle,
}: {
  number: number;
  score: number;
  total: number;
  time: string;
  grid: boolean[];
  handle: string;
}) {
  return (
    <Frame>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <Brand />
        <div style={{ fontSize: 36, color: C.ink2, fontWeight: 600 }}>{`#${number}`}</div>
      </div>
      <div style={{ display: "flex", alignItems: "flex-end", gap: 40 }}>
        <div style={{ display: "flex", alignItems: "baseline", fontWeight: 800, letterSpacing: -8 }}>
          <span style={{ fontSize: 220, lineHeight: 0.9 }}>{score}</span>
          <span style={{ fontSize: 110, color: C.ink3, margin: "0 16px" }}>/</span>
          <span style={{ fontSize: 110, color: C.ink2 }}>{total}</span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", paddingBottom: 24 }}>
          <span style={{ fontSize: 34, color: C.ink2 }}>{handle}</span>
          <span style={{ fontSize: 34, color: C.ink2 }}>{`in ${time}`}</span>
        </div>
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div style={{ display: "flex", gap: 10 }}>
          {grid.map((ok, i) => (
            <div
              key={i}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                width: 56,
                height: 56,
                borderRadius: 10,
                background: ok ? C.ok : C.bad,
              }}
            >
              <Mark ok={ok} />
            </div>
          ))}
        </div>
        <div style={{ fontSize: 38, fontWeight: 700, color: C.accent }}>Can you beat it?</div>
      </div>
    </Frame>
  );
}
