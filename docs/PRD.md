# Real or AI: Product Requirements (as built)

Status: as built (2026-12-29); supersedes the research draft (`realorai-research/PRD.md`). Companions: `docs/SPEC.md` (technical), `docs/IMAGE-SOURCING.md` (content pipeline), `docs/API.md` (HTTP contract).

This document describes what the code does today. Where the UI was still being built when this was written (pages under `src/app/**` other than the API), the screen descriptions follow the plan and the existing components and are marked **(UI in progress, unverified)**. Anything not checked against code is marked **unverified**.

## Changes from the research draft

| Topic | Research draft | As built (owner decision) |
|---|---|---|
| Real/AI mix | Coin flip per slot, 1–9 AI, count never announced | **Exactly 5 real + 5 AI** every day, in a CSPRNG-shuffled order that is the same for everyone. Players are told about the 5/5 split up front. |
| Reveal | Instant reveal after each guess | **Answers revealed only at the end**, after all 10 guesses. Each guess is still locked server-side as soon as it is made. |
| Auth | Self-hosted Better Auth + Resend email | **Neon Managed Better Auth** (`@neon/auth`), email OTP. The app has no email-sending code. |
| Account data | `users`/`user_stats` tables owned by Better Auth | App-owned `profiles` table keyed by the Neon Auth user id. Stats are computed on read, so there is no stats table. |
| Account deletion | Self-serve hard delete | All app data is deleted and the user is signed out. The managed service does not support self-service deletion of the auth identity, so an admin removes it in Neon. |
| Leaderboard flags | too_fast, bot, multi (>20 per network), late, merged | `too_fast`, `late`, `merged_conflict`, `moderated`. No per-network "multi" flag and no BotID in the MVP. |
| Per-image "% correct" | Live Redis counters | Computed from `play_answers` when the result is built |
| Cron alerts | Email via Resend | Written to the logs only |
| Repo | Private | Public. No secrets, label manifests or seeds are committed. |

## 1. Problem and goals

AI portraits now pass as photographs in feeds, dating apps and scams, and most people overrate how well they can tell. A short **daily** game makes that gap tangible and shareable. The format is Wordle's: one puzzle a day, the same for everyone, a spoiler-free emoji result, and streaks.

Goals:
1. A 1–2 minute daily ritual that people come back to (streaks) and share (emoji card).
2. A fair global daily leaderboard that anonymous players can join, with no sign-up wall.
3. Optional email-code login that keeps history and streaks across devices.
4. Credible, ethically sourced images with clear provenance and a working takedown path.

## 2. Users

| Segment | What they want |
|---|---|
| Casual daily-puzzle players (phone-first) | Fast, satisfying, shareable, no account |
| Tech-curious players and AI skeptics | Hard images, per-image stats, comparison with everyone else |
| Educators and media-literacy people | Credits, model disclosure; explanations later |
| Competitive players | Fair ranking, tie-breakers, streaks, history |

Mobile web is the primary target (assumption). Desktop works fully, with keyboard shortcuts.

## 3. Core loop

```
Open today's puzzle ("5 real photos, 5 AI. Which is which?")
  → guess 10 portraits one at a time (Real / AI); each guess locks, nothing is revealed
  → after guess 10: score, time, rank, each image's true label, % of players right, credits
  → share the emoji card → friends open /r/<share_id> → they play
  → optional email-code login to keep the streak → come back after 00:00 UTC
```

## 4. Game rules (as built)

| Rule | As built |
|---|---|
| Images per day | 10 (`ITEM_COUNT`) |
| Mix | Exactly 5 real + 5 AI (`selectDay`: uniform sample of 5 approved images per label, then a Fisher–Yates shuffle using `crypto.randomInt`). Players are told the split. |
| Order | Stored once in `puzzle_items.position` and served to everyone, so "did you get #4?" conversations work |
| Guess | Real / AI buttons. Keyboard: `R` or `←` for Real, `A` or `→` for AI. A guess can't be undone. |
| Feedback during play | None. Only progress is shown ("Portrait 3 of 10") and the guess is confirmed as locked in. No label, correctness, running score, % correct or credit before guess 10. |
| Reveal | The 10th guess finalizes the play atomically and returns the full result |
| Score | 1 point per correct guess, 0–10. A voided image counts as correct for everyone. |
| Time | Measured on the server: each image's time runs from the previous event (start or previous guess) to this guess. Total = sum. Shown on results. Used only as a tie-breaker. No visible timer. |
| Attempts | One per puzzle per identity (account and device). Pressing Start commits the attempt. It can be resumed until the puzzle closes. |
| Day boundary | 00:00 UTC. `puzzle_date` is the UTC date. |
| Puzzle number | `puzzle_date − LAUNCH_DATE + 1`. If `LAUNCH_DATE` is unset, the earliest scheduled puzzle is #1. |
| Late finish | Guesses are accepted until 00:30 UTC on D+1. A play finished after 00:00 counts for score, history and streak, but is flagged `late` and is not ranked. After 00:30, an unfinished play expires (HTTP 410 `puzzle_closed`). |
| Archive | Not in MVP |

**Deduction under a known 5/5 split.** A player could count their own guesses ("I've said AI five times, so the rest must be real"). That only holds if every earlier guess was right. Correctness is hidden until the end, so nothing about the truth can be deduced mid-round. Honest caveats: the server does not force players to guess 5/5, so answering "Real" ten times guarantees exactly 5/10. That is the same expected score as random guessing, so it isn't an exploit, but it sets a floor. Shared answer keys are accepted (see §8).

### 4.1 Streaks

- **Current streak**: consecutive UTC puzzle days with a completed play, at any score. It is 0 unless the last completed day is today or yesterday ("as of read time").
- **Max streak**: the longest such run ever.
- Late finishes (00:00–00:30) count. An expired play breaks the streak.
- No streak freeze in MVP.
- Streaks are always **recomputed from completed plays**, never stored or incremented, so merges and moderation can't corrupt them. Plays flagged `merged_conflict` are excluded.

### 4.2 Stats

`GET /api/me/stats` returns:
- played, completed and completion %. Today's unfinished play is not counted against completion.
- average score, best score and best time at that score
- perfect (10/10) days
- a 0–10 score histogram
- current and max streak
- the last 60 completed days, with share ids

The result also carries rank, total ranked players, a percentile ("you beat N% of ranked players") and per-image % correct.

## 5. Identity and merge

### 5.1 Anonymous players (default)

The first `POST /api/play/start` issues a signed, httpOnly device cookie `roai_aid` (400 days) and creates an `anon_players` row with a generated handle ("Curious Otter 4821"). Anonymous players can play, see results, share, appear on the leaderboard under their handle, report images and see device-local stats. They cannot keep history across devices or set a display name. Settings offer "reset my data" (`POST /api/me/reset-anon`), which deletes that device's unclaimed plays and clears the cookie.

### 5.2 Login (optional)

- Email → 6-digit code → signed in, via Neon Managed Better Auth (email OTP). Sign-up is implicit.
- Code length, expiry and attempt limits are set by Neon (**unverified**). Our proxy adds send limits of 5/hour per email and 10/hour per IP.
- No passwords and no social login in MVP.
- After login, a player can set a display name: 3–20 characters (letters, numbers, space, `.`, `_`, `-`), with a small profanity/impersonation blocklist. Clearing it falls back to the generated handle.
- Local development has a fake login (`DEV_AUTH=true`, fixed code `424242` printed in the server log). It is hard-disabled on Vercel and whenever Neon Auth is configured.

### 5.3 Merging device → account

The merge (`claimAnon`) runs in two places: from `POST /api/me/claim` right after sign-in, and lazily on any authenticated request that still carries an unclaimed device cookie.
1. The device's plays for puzzles the account hasn't played move to the account. This includes an in-progress play, which can then be finished as the account.
2. **Same-puzzle conflict:** the account's play wins. The device play is flagged `merged_conflict`, marked ineligible and removed from the leaderboard. It stays in the database but is excluded from stats and streaks.
3. A new profile adopts the device's generated handle.
4. A device already claimed by a different account is left alone.
5. Merges are idempotent.
6. Plays always record the device id, even when signed in, so logging out on the same device cannot replay the day.
7. Accepted gap: playing signed-in on device A and then logged-out on device B allows a second play, which is withdrawn from the board if B later signs in.

## 6. Screens (UI in progress, unverified)

| # | Screen | Behaviour |
|---|---|---|
| S0 | Today `/` | Puzzle number and date, streak, the 5/5 rule ("5 real photos, 5 AI"), Play CTA, "one try per day". Shows the result (S3) if already played, or a "being prepared" state if no puzzle is available. |
| S1 | Play | "Portrait n of 10" plus a progress dot strip. One 4:5 portrait (pinch zoom allowed). Real / AI buttons with key hints. Neutral alt text "Portrait n of 10". No metadata, credits or timer. |
| S2 | Locked-in confirmation | Brief "Locked in: real photo / AI" (announced via `aria-live`), then the next image. **Replaces the research draft's per-image reveal overlay.** The next image is already delivered as the look-ahead. |
| S3 | Results (end reveal) | Score "8 / 10", verdict line, time, correct/wrong strip, rank and percentile or a visible not-ranked reason, streak, share block, and a recap grid with true label, your guess, % correct and credit for each image. Also a report link, a login CTA for anonymous players, a countdown to 00:00 UTC, and "You vs your friend" when arriving from a share link. |
| S4 | Share | See §7 |
| S5 | Leaderboard | Today and past days. Top 100 (rank, handle, score, time), own rank, player count, mean score, histogram. Past days show as final after 00:30 UTC. |
| S6 | Stats | §4.2. Anonymous players see device stats and a "log in to sync" prompt. |
| S7 | Login | Email → code. After sign-in, the claim runs and reports merged plays. |
| S8 | Settings | Display name, high-contrast share emoji, reduce motion, sign out, delete account or reset anonymous data |
| S9 | Static | How to play, About and image ethics, Credits, Privacy, Terms, Report/Takedown |

The closed-puzzle state ("This puzzle has closed") is shown when a guess is rejected with 410.

## 7. Sharing

Share text is built server-side by `src/server/game/share.ts` and returned in `ResultDTO.share.text`:

```
Real or AI #42 8/10 ⏱1:12
🟩🟩🟥🟩🟩🟩🟥🟩🟩🟩
🔥5 realorai.app/r/k3J9xQ2bZp
```

- Line 1: `Real or AI #<n> <score>/<count>`, then ` 🎯` if perfect, then ` ⏱m:ss`.
- Line 2: one cell per image in puzzle order, 🟩 for correct and 🟥 for wrong. High-contrast mode uses 🟦/🟧. The client swaps these, and the server also supports it.
- Line 3: `🔥<streak> ` prefix only when the streak is ≥ 2, then `<host>/r/<share_id>`. The host comes from `NEXT_PUBLIC_SITE_URL` (the domain shown above is a placeholder). `share_id` is 10-char base62.
- Correctness only: no labels, so the card is spoiler-free (unit-tested).
- `/r/<share_id>` shows the shared score, grid and handle only, with no images and no answers. The data comes from the DB, so it can't be forged. It invites the visitor to play and remembers the friend's score for the comparison on S3.
- Its OG card (score + grid + branding) has **no faces**. **(OG route in progress, unverified.)**

## 8. Leaderboard rules

- One global board per `puzzle_date`, including anonymous players (generated handles) and signed-in players (display name, else handle).
- **Ranked if:** completed, it is the identity's only play for that puzzle, and it carries none of these flags:

| Flag | When | Player copy (paraphrased from `ResultsView`) |
|---|---|---|
| `too_fast` | ≥ 3 images answered in < 350 ms, or total < 4 s | "Too fast to rank…" |
| `late` | Finished at or after 00:00 UTC D+1 | "You finished after midnight UTC…" |
| `merged_conflict` | Device play lost to the account's play on merge | "You also played on another device…" |
| `moderated` | Recognized and displayed; no admin action sets it yet (see SPEC §15) | "Removed by moderation" |

- Flagged plays are **never hidden silently**. The result always says "not ranked" and why. Score, history and streak still count, except for `merged_conflict` plays.
- **Order:** score desc, then total time asc, then submission time asc.
- Display: top 100 plus your own rank. The board is public and spoiler-free. It counts as "final" after 00:30 UTC.
- Moderation voids (§11) recompute scores and rebuild the board.
- Answer sharing is accepted: there are no prizes. Mitigations: answers are only delivered at the end of a completed play, share pages never show images or answers, and the Credits page hides today's answers from anyone who hasn't finished.

## 9. Accessibility

- Keyboard play (`R`/`A`, arrow keys). Focus moves into the game when the view changes. Progress and lock-ins are announced through a polite `aria-live` region.
- Neutral alt text during play ("Portrait 3 of 10"). Descriptive alt text would leak tells, and the task is inherently visual, so blind players can't play the core game. The About page should say so.
- Colour is never the only signal (icons and words alongside colour). There is a high-contrast share palette and a reduce-motion preference stored in localStorage and applied before first paint.
- Zoom stays enabled. Targets: WCAG 2.1 AA for the chrome, 320 px viewports, 200% text. **(Audit not yet done, unverified.)**

## 10. Privacy

- **Stored:**
  - device id (cookie) and its handle
  - plays and guesses with server timings
  - a daily-salted IP hash (HMAC-derived salt per UTC day, truncated SHA-256; raw IPs are never stored) and a user-agent hash on each play
  - display name
  - the Neon Auth user id
- **Email** lives in Neon Auth, not in app tables. Exceptions: `ADMIN_EMAILS` config, and an optional contact email on image reports.
- **Cookies:** `roai_aid` (functional) and the Neon Auth session cookie. Dev mode uses `roai_dev_session`.
- **Analytics:**
  - Vercel Web Analytics (page views) only on Vercel deployments.
  - PostHog only if `NEXT_PUBLIC_POSTHOG_KEY` is set, with in-memory persistence, no autocapture, text masking and no session recording.
  - Events: `play_start`, `play_complete`, `share_click`. They never carry labels.
  - Whether this needs a consent banner in the EU/UK is **unverified** (legal check).
- **Deletion:** `DELETE /api/me` hard-deletes the account's plays, its claimed device records and its profile, detaches its reports and signs out. Neon's managed auth returns 404 for self-service user deletion, so the response says `auth_user_deleted: false` and an admin must remove the identity via the Neon console, API or CLI. Hard-deleting plays slightly changes historical % correct; the research draft's "anonymize and keep" was not built.
- **Retention:** hashed IP/UA metadata is cleared by the daily cron after 30 days.
- **Age:** 13+ in the Terms, with no age gate.

## 11. Moderation and takedown

- **Pre-publication:** only manifest entries marked `"approved": true` are ingested (IMAGE-SOURCING.md).
- **Report:** `POST /api/report` with reason `self` / `copyright` / `offensive` / `wrong_label` / `other`, optional details (≤ 1000 chars) and an optional contact email. It is accepted only for images that have already appeared (puzzle date ≤ today) and is rate-limited to 10/hour per IP. Non-players use the same form from the Report/Takedown page.
- **Admin service** (`src/server/admin.ts`), for `ADMIN_EMAILS` only, with every action written to `audit_log`:
  - list reports
  - resolve a report as keep or retire
  - retire an image
  - view the 14-day schedule with labels and play counts
  - schedule ahead
  - unschedule a future day
  - **(Admin UI in progress, unverified.)**
- **Retire:**
  - If the image is in a future puzzle that nobody has played, that day is unscheduled, its other images return to the pool, and the day is refilled on the next scheduling run.
  - If the puzzle is live or past, the item is **voided**: it counts as correct for everyone, scores are recomputed from `play_answers`, the board is rebuilt, and the image is replaced by a neutral "removed" placeholder with no credit.
- **SLA target** (process, not code): soft-remove "this is me" and copyright reports within 24 h.

## 12. Success metrics (targets are assumptions)

| Metric | Target (first 60 days) |
|---|---|
| Completion rate (completed / started) | ≥ 90% |
| Share rate (share clicks / completions) | ≥ 15% |
| D1 / D7 retention | ≥ 30% / ≥ 15% |
| Login conversion (of players with ≥ 3 days) | ≥ 20% |
| Difficulty health | Mean 5.5–7.5; each image 15–90% correct |
| Flagged / completed | < 2% |
| Puzzle available at 00:00 UTC | 100% of days |

North star: daily completed plays. Share k-factor tracking (share landing events) is not instrumented yet.

## 13. Scope

**Built (MVP, backend complete; UI in progress):**
- daily 5/5 puzzle with end reveal
- anonymous play with a signed device cookie, resume, one play per day
- Neon Auth OTP login, merge, display names
- streaks, stats, histogram
- global leaderboard with Redis and Postgres fallback
- share text and `/r/<id>`
- reports, retire/void moderation, audit log
- cron with lazy scheduling fallback, rate limits, plausibility flags
- image pipeline scripts, dev seed, health check

**Later:**
- archive play, streak freeze, friends leagues, social login
- explanations of tells, educator mode, difficulty curve
- PWA/push, weekly recap card, monetization (requires Vercel Pro: Hobby is personal/non-commercial)
- BotID behind `BOTID_ENABLED`
- network-level multi-play flag, IP-hash retention purge, data export

**Non-goals:** a general AI detector, user uploads, real-money prizes, non-portrait images, native apps, model benchmarking claims.

## 14. Risks

| Risk | Mitigation |
|---|---|
| Likeness/consent complaints from real-photo subjects | Strict sourcing exclusions, neutral "camera photo or AI?" copy, no faces in OG cards, report → retire/void, commissioned portraits before monetization |
| Class-level tells (size, metadata, style) make it trivial | Identical normalization for both labels; prompt matching. The distribution audit is still manual (IMAGE-SOURCING §4). |
| Difficulty drift as models improve | Watch per-image % correct and mix sources. Automatic calibration was not built. |
| Content buffer runs out | Cron alerts in the logs when the pool covers < 10 days. Start shows "being prepared" rather than failing. |
| Viral spike costs | Redis board and rate limits, CDN images on R2 with zero egress, Postgres fallbacks |
| Answer leaking on social | Accepted; the leaderboard has no prizes |
| Auth identity can't be self-deleted | Documented manual admin step. Revisit if Neon adds support. |
