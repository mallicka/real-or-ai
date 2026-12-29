"use client";

import { useEffect, useRef } from "react";

/** Closes the header popover menu when one of its links is followed. */
export function MenuCloser() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const menu = ref.current?.closest<HTMLElement>("[popover]");
    if (!menu) return;
    const onClick = (e: MouseEvent) => {
      if (!(e.target as Element | null)?.closest("a")) return;
      try {
        menu.hidePopover();
      } catch {
        // popover unsupported or already closed
      }
    };
    menu.addEventListener("click", onClick);
    return () => menu.removeEventListener("click", onClick);
  }, []);
  return <span ref={ref} hidden />;
}
