/** Score distribution 0–10. Single series: one neutral fill, the viewer's own score in accent. */
export function VerticalHistogram({ counts, highlight, label }: { counts: number[]; highlight?: number | null; label: string }) {
  const max = Math.max(1, ...counts);
  return (
    <figure className="lb-hist" style={{ margin: 0 }}>
      <ol className="vbars" aria-label={label}>
        {counts.map((c, score) => (
          <li
            key={score}
            className={score === highlight ? "vbar is-me" : "vbar"}
            title={`${score}/10: ${c} ${c === 1 ? "player" : "players"}`}
          >
            <span className="vbar-col" aria-hidden="true">
              <span className="vbar-fill" style={{ height: `${(c / max) * 100}%` }} />
            </span>
            <span aria-hidden="true">{score}</span>
            <span className="sr-only">
              {score} out of 10: {c} {c === 1 ? "player" : "players"}
            </span>
          </li>
        ))}
      </ol>
    </figure>
  );
}

export function HorizontalHistogram({ counts, highlight }: { counts: number[]; highlight?: number | null }) {
  const max = Math.max(1, ...counts);
  return (
    <ol className="hbars" aria-label="Your score distribution">
      {counts
        .map((c, score) => ({ c, score }))
        .reverse()
        .map(({ c, score }) => (
          <li key={score} className={score === highlight ? "hbar is-me" : "hbar"}>
            <span className="hbar-key" aria-hidden="true">
              {score}
            </span>
            <span className="hbar-track">
              <span className="hbar-fill" style={{ width: `${Math.max(6, (c / max) * 100)}%` }}>
                <span aria-hidden="true">{c}</span>
                <span className="sr-only">
                  {score} out of 10: {c} {c === 1 ? "day" : "days"}
                </span>
              </span>
            </span>
          </li>
        ))}
    </ol>
  );
}
