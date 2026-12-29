"use client";

import { Analytics as VercelAnalytics } from "@vercel/analytics/next";
import { useEffect } from "react";

type EventName = "play_start" | "play_complete" | "share_click";
type Props = Record<string, string | number | boolean>;

type PosthogLike = { capture: (event: string, props?: Props) => void };
let posthog: PosthogLike | null = null;
const queue: [EventName, Props | undefined][] = [];

const POSTHOG_KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY;
const POSTHOG_HOST = process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com";
const VERCEL_ENV = process.env.NEXT_PUBLIC_VERCEL_ENV;

/** Product analytics event. No-ops unless PostHog is configured. Never pass labels. */
export function track(event: EventName, props?: Props) {
  if (!POSTHOG_KEY) return;
  if (posthog) posthog.capture(event, props);
  else if (queue.length < 20) queue.push([event, props]);
}

export function Analytics() {
  useEffect(() => {
    if (!POSTHOG_KEY || posthog) return;
    let cancelled = false;
    import("posthog-js")
      .then(({ default: ph }) => {
        if (cancelled) return;
        ph.init(POSTHOG_KEY, {
          api_host: POSTHOG_HOST,
          persistence: "memory",
          autocapture: false,
          mask_all_text: true,
          disable_session_recording: true,
          capture_pageview: true,
        });
        posthog = ph as unknown as PosthogLike;
        for (const [e, p] of queue.splice(0)) posthog.capture(e, p);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  return VERCEL_ENV ? <VercelAnalytics /> : null;
}
