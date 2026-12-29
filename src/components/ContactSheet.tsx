import type { CSSProperties } from "react";

/**
 * Decorative darkroom contact sheet for the home page: two strips of five abstract,
 * face-free frames, each marked "?". Pure markup + CSS; the caller hides it from
 * assistive tech and on small screens.
 */
const FRAMES: { hue: number; x: number; y: number; angle: number }[] = [
  { hue: 32, x: 22, y: 30, angle: 140 },
  { hue: 18, x: 70, y: 22, angle: 200 },
  { hue: 40, x: 40, y: 72, angle: 165 },
  { hue: 12, x: 78, y: 64, angle: 120 },
  { hue: 28, x: 30, y: 48, angle: 220 },
  { hue: 36, x: 64, y: 38, angle: 185 },
  { hue: 22, x: 18, y: 76, angle: 150 },
  { hue: 44, x: 56, y: 18, angle: 230 },
  { hue: 16, x: 82, y: 50, angle: 130 },
  { hue: 30, x: 44, y: 60, angle: 205 },
];

function Strip({ from }: { from: number }) {
  return (
    <div className="cs-strip">
      {FRAMES.slice(from, from + 5).map((f, i) => {
        const n = from + i + 1;
        return (
          <div
            key={n}
            className={`cs-frame${n === 7 ? " is-marked" : ""}`}
            style={{ "--h": f.hue, "--x": `${f.x}%`, "--y": `${f.y}%`, "--a": `${f.angle}deg` } as CSSProperties}
          >
            <span className="cs-q">?</span>
            <span className="cs-num">{String(n).padStart(2, "0")}A</span>
          </div>
        );
      })}
    </div>
  );
}

export function ContactSheet() {
  return (
    <div className="contact-sheet">
      <Strip from={0} />
      <Strip from={5} />
      <p className="cs-caption">
        <span>Today&apos;s roll</span>
        <span>5 real · 5 not</span>
      </p>
    </div>
  );
}
