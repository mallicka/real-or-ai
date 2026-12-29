"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { RevealItemDTO } from "@/lib/api-types";
import { CreditLine } from "./Credit";

const labelText = (l: "real" | "ai") => (l === "real" ? "Real photo" : "AI");

export function RevealGrid({ items }: { items: RevealItemDTO[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (open !== null && !d.open) d.showModal();
    if (open === null && d.open) d.close();
  }, [open]);

  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    const onClose = () => {
      setOpen(null);
      triggerRef.current?.focus();
    };
    // Light-dismiss fallback for browsers without <dialog closedby>
    const onClick = (e: MouseEvent) => {
      if ("closedBy" in HTMLDialogElement.prototype || e.target !== d) return;
      const r = d.getBoundingClientRect();
      const inside = r.top <= e.clientY && e.clientY <= r.bottom && r.left <= e.clientX && e.clientX <= r.right;
      if (!inside) d.close();
    };
    d.addEventListener("close", onClose);
    d.addEventListener("click", onClick);
    return () => {
      d.removeEventListener("close", onClose);
      d.removeEventListener("click", onClick);
    };
  }, []);

  const item = open !== null ? items[open] : null;

  return (
    <>
      <ol className="reveal-grid">
        {items.map((it, i) => (
          <li key={it.position} className="reveal" data-testid="reveal-item">
            <button
              type="button"
              className="reveal-thumb"
              onClick={(e) => {
                triggerRef.current = e.currentTarget;
                setOpen(i);
              }}
              aria-label={`View portrait ${it.position + 1} larger`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={it.url} width={it.width} height={it.height} alt="" loading="lazy" decoding="async" />
              <span className="reveal-num" aria-hidden="true">
                {it.position + 1}
              </span>
            </button>
            <div className="reveal-body">
              <p className="reveal-head">
                <span className="sr-only">Portrait {it.position + 1}: </span>
                <span className={`badge badge-${it.label}`}>{it.label === "real" ? "REAL PHOTO" : "AI"}</span>
                <span className={`mark ${it.correct || it.voided ? "is-ok" : "is-bad"}`}>
                  <span aria-hidden="true">{it.correct || it.voided ? "✓" : "✗"} </span>
                  {it.voided ? "Voided" : it.correct ? "Right" : "Wrong"}
                </span>
              </p>
              <p className="reveal-guess">You said {labelText(it.guess)}</p>
              <p className="reveal-pct">
                {it.pct_correct !== null ? (
                  <>
                    <span className="tabular">{Math.round(it.pct_correct)}%</span> of players got it right
                  </>
                ) : (
                  "No player stats yet"
                )}
              </p>
              <p className="reveal-credit">
                <CreditLine label={it.label} credit={it.credit} voided={it.voided} />
              </p>
              <Link className="reveal-report" href={`/report?id=${encodeURIComponent(it.public_id)}`}>
                Report
              </Link>
            </div>
          </li>
        ))}
      </ol>

      <dialog
        ref={dialogRef}
        className="viewer"
        aria-labelledby="viewer-title"
        {...({ closedby: "any" } as Record<string, string>)}
      >
        {item ? (
          <div className="viewer-inner">
            <div className="viewer-bar">
              <h2 id="viewer-title" className="viewer-title">
                Portrait {item.position + 1} · {item.label === "real" ? "Real photo" : "AI"}
              </h2>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(null)}>
                Close
              </button>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              className="viewer-img"
              src={item.url}
              width={item.width}
              height={item.height}
              alt={`Portrait ${item.position + 1}, ${item.label === "real" ? "a real photo" : "AI-generated"}`}
            />
            <p className="viewer-meta">
              You said {labelText(item.guess)} ·{" "}
              {item.voided ? "voided, counts as right" : item.correct ? "✓ right" : "✗ wrong"}
              {item.pct_correct !== null ? ` · ${Math.round(item.pct_correct)}% got it right` : ""}
            </p>
            <p className="viewer-meta">
              <CreditLine label={item.label} credit={item.credit} voided={item.voided} />
            </p>
            <div className="viewer-nav">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={open === 0}
                onClick={() => setOpen((o) => (o === null ? o : Math.max(0, o - 1)))}
              >
                ← Previous
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={open === items.length - 1}
                onClick={() => setOpen((o) => (o === null ? o : Math.min(items.length - 1, o + 1)))}
              >
                Next →
              </button>
            </div>
          </div>
        ) : null}
      </dialog>
    </>
  );
}
