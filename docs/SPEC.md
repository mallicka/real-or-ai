# Real or AI: Technical Specification (as built)

Status: as built (2026-12-29); supersedes the research draft (`realorai-research/SPEC.md`). Companions: `docs/PRD.md`, `docs/IMAGE-SOURCING.md`, `docs/API.md` (the HTTP contract, which is authoritative for request/response shapes).

This document describes the code in `src/server/**`, `src/app/api/**`, `src/lib/api-types.ts`, `drizzle/`, `scripts/**` and `tests/**`. Pages and components were still being built when this was written; statements about them are marked **(UI in progress, unverified)**.

## Changes from the research draft

| Area | Research draft | As built |
|---|---|---|
| Label mix | Per-slot coin flip, 1–9 AI | Exactly 5 real + 5 AI, CSPRNG shuffle (`selectDay`) |
| Reveal | Per-image reveal after a locked guess | End-only reveal. Guesses are locked per request, and the 10th finalizes atomically. |
| DB driver | `neon-http` (CTE writes) + `neon-serverless` | node-postgres `Pool` + `attachDatabasePool` (works with Neon or local Postgres); interactive transactions with `SELECT … FOR UPDATE`. PGlite for tests and keyless dev. |
| Auth | Better Auth 1.7 + Resend + `user`/`session` tables in our DB | Neon Managed Better Auth (`@neon/auth`) through a restricted proxy; an app-owned `profiles` table (no FK into `neon_auth`); no email code |
| Stats | `user_stats` table upserted on change | Computed on read from completed plays |
| % correct | Redis counters / `image_stats` | Aggregated from `play_answers` at result time |
| Redis keys | `lb`, counters, puzzle cache, rate limits | Only `lb:v2:{date}`, `lbname:v2:{date}`, `rl:*` |
| Image statuses | ingested / approved / rejected / scheduled / used / retired | approved / scheduled / used / retired (review happens in the offline manifest) |
| Bot defence | BotID + `bot` / `multi` flags | Rate limits + `too_fast` only. BotID not included. |
| Cron alerts | Email (`ALERT_EMAIL`) | `console.warn("[cron] ALERT …")` only |
| Puzzle cache | `'use cache'` + `cacheTag` + Redis mirror | 30 s in-process Map per instance |

## 1. Architecture

```
browser ─HTML (static shell)─▶ Next.js 16.5 App Router pages (Cache Components)
   │─JSON (no-store)─▶ /api/play/*, /api/me/*, /api/leaderboard/*, /api/report
   │─OTP─▶ /api/auth/[...path] (restricted proxy) ─▶ Neon Managed Better Auth
   │─IMG─▶ IMAGE_CDN_BASE/img/<public_id>.webp (Cloudflare R2 custom domain)
route handlers ─▶ src/server/** service layer ─▶ Postgres (Neon; source of truth)
                                              └▶ Upstash Redis (optional: board ZSET, rate limits)
Vercel Cron (daily 01:00 UTC) ─▶ /api/cron/daily
```

- **Runtime:** Next.js 16.5.3, React 19.3, Node runtime, `cacheComponents: true` (and `partialPrefetching`) in `next.config.ts`.
- **Service layer:** `src/server/**` holds all game rules. Route handlers are thin: parse, rate-limit, resolve identity, call the service, map errors via `handleError` (`GameError` → its status, `DbUnavailableError`/`ConfigError` → 503, anything else → 500 with no details).
- **Lazy initialization:** DB, Redis, Neon Auth and secrets are all read lazily. Build, lint, typecheck and unit tests run with no env vars. Every DB/cookie read in a route sits behind `connection()` or is a POST.
- **Libraries:** Drizzle ORM 0.45.4, drizzle-kit 0.31.11, `pg`, `@electric-sql/pglite` 0.6.4, `@upstash/redis` 1.41.1, `@upstash/ratelimit` 2.2.4, zod 4, sharp 0.35 (scripts only), Vitest 5.

### 1.1 Rendering and label-hiding strategy

- **No puzzle data in HTML/RSC.** Pages render a static shell, and the client game island (`src/components/game/GameIsland.tsx`) fetches state from no-store JSON APIs. Server-side puzzle objects with labels (`Puzzle` in `game/puzzle.ts`) live in `server-only` modules and are never serialized.
- **Allowlisted DTO builders.** `imageDto`, `inProgressDto`, the guess response and `buildResult` in `game/play.ts` are the only functions that shape player payloads.
  - In progress: `{position, guess}` for the player's own guesses, and `{position, public_id, url, width, height}` for images.
  - `upcoming()` returns the current image plus at most one look-ahead.
- **Results only for completed plays.** `buildResult` throws `409 incomplete` unless `status = 'submitted'`. `GET /api/play/result` and `getCurrent` both go through it.
- **Caching headers.** Every player-specific response sends `Cache-Control: private, no-store` (`http.ts`). The public leaderboard is the only CDN-cacheable JSON.
- **Credits page** (`pages.ts:getCreditsForViewer`): shows days before today, plus today only if this viewer has completed it.
- **Share page** (`getSharePublic`): returns score, grid and handle only.
- **Images.** URLs are `IMAGE_CDN_BASE + /img/<22-char base62>.webp`. The id is random and unrelated to the label, and both labels share the same host, type and headers. Voided or retired items are served as `/removed.svg`.

## 2. Data model

Source: `src/server/db/schema.ts`. The DDL is the committed migration `drizzle/0000_init.sql` (generated by drizzle-kit, applied by `pnpm db:migrate`). Enums:
- `image_label` (real, ai)
- `image_status` (approved, scheduled, used, retired)
- `puzzle_status` (scheduled, live, archived)
- `play_status` (in_progress, submitted, expired)
- `report_status` (open, resolved_removed, resolved_kept)

| Table | Key columns | Notes |
|---|---|---|
| `profiles` | `user_id text PK`, `handle`, `display_name`, timestamps | Keyed by the Neon Auth (or dev) user id. **No FK into `neon_auth`.** Created lazily (`ensureProfile`). On first claim it adopts the device handle. |
| `anon_players` | `id uuid PK` (the cookie id), `handle`, `claimed_by_user_id`, `claimed_at`, `created_at`, `last_seen_at` | One row per device. `last_seen_at` is never updated (gap). |
| `images` | `id uuid PK`, `public_id` unique (CHECK `^[0-9A-Za-z]{22}$`), `label`, `source`, `source_url`, `license`, `author_name`, `author_url`, `generator_model` (CHECK: required when `label='ai'`), `prompt`, `tags jsonb`, `width`, `height`, `sha256` unique, `status` (default approved), `used_on` | Labels, prompts and tags are server/admin only |
| `daily_puzzles` | `id uuid PK`, `puzzle_date` unique, `puzzle_number`, `status`, `published_at` | |
| `puzzle_items` | PK (`puzzle_id`, `position`), `image_id` **globally unique** (an image is never reused), `voided` | Position CHECK 0–49. Cascades on puzzle delete. |
| `plays` | `id uuid PK`, `puzzle_id`, `user_id`, `anon_id` (FK, set null), `status`, `next_position`, `started_at`, `last_event_at`, `submitted_at`, `duration_ms`, `score`, `token_nonce` unique, `share_id` unique, `leaderboard_eligible`, `flags text[]`, `ip_hash`, `ua_hash` | Partial unique (`puzzle_id`, `user_id`) and (`puzzle_id`, `anon_id`) = one play per identity. Partial leaderboard index on (`puzzle_id`, score desc, duration asc, submitted asc) where submitted and eligible. CHECK: submitted ⇒ `submitted_at`, `score` and `duration_ms` are set. |
| `play_answers` | PK (`play_id`, `position`), `guess`, `correct`, `answered_at`, `ms_taken` | Immutable guess log (the PK makes each position write-once). Cascades on play delete. |
| `image_reports` | `id`, `image_id`, `reason` (CHECK in self/copyright/offensive/wrong_label/other), `details`, `contact_email`, reporter user/anon ids, `status`, resolution fields | |
| `audit_log` | `bigserial id`, `actor`, `action`, `target`, `details jsonb` | All admin actions |
| `app_meta` | `key PK`, `value` | `cron:last_ok` heartbeat |

There is no `user_stats`, `image_stats`, `phash` or `difficulty` column. Migrations are committed SQL (`drizzle/0000_init.sql` + `meta/`). New schema changes go through `pnpm db:generate` → commit → `pnpm db:migrate`.

## 3. Redis (Upstash, optional)

`src/server/redis.ts` creates the client lazily. It accepts `KV_REST_API_URL`/`KV_REST_API_TOKEN` (Vercel Marketplace names) or `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN`. `withRedis(fn)` returns `undefined` when Redis is absent or throws. After an error, Redis is skipped for 30 s so requests fall back fast.

| Key | Type | Contents | TTL |
|---|---|---|---|
| `lb:v2:{YYYY-MM-DD}` | ZSET | member = play id, score = composite (§3.1) | 8 days |
| `lbname:v2:{YYYY-MM-DD}` | HASH | play id → display handle | 8 days |
| `rl:{rule}:…` | (managed by `@upstash/ratelimit`) | sliding-window counters, prefix `rl:<ruleName>`, identifier = IP hash / play id / user id / email hash | library-managed |

Nothing else is stored in Redis: no puzzle cache, no % correct counters, no sessions.

### 3.1 Score encoding (`leaderboard/encoding.ts`)

One double encodes the ranking so that a higher value is better:

```
D = 3_600_000   (duration cap: 1 h, ms)
T = 86_400_000  (ms in a UTC day)
composite = score·D·T + (D−1−min(duration, D−1))·T + (T−1−clamp(submitted − dayStart, 0, T−1))
```

The maximum for score 10 is about 3.1e15, below 2^53, so it is exact (unit-tested, with round-trip and an ordering property test). `decodeScore` recovers score and duration for display.

Caveats:
- Durations over 1 h tie in Redis but are ordered exactly in Postgres.
- Redis breaks exact ties by member order; Postgres breaks them by `id asc`.

### 3.2 Board reads and writes (`leaderboard/store.ts`)

- **Write:** when an eligible play finalizes, `recordPlay` runs `MULTI ZADD + HSET + EXPIRE`. Merge conflicts and deletions call `withdrawPlay` (`ZREM` + `HDEL`). Display-name changes and merges call `renamePlays`, which updates `lbname` only for plays already on the board (last 2 days).
- **Read top N:** dates no more than 2 days after close use Redis.
  - `ZCARD = 0` triggers a one-time rebuild from Postgres (to handle a flush), then `ZRANGE … REV WITHSCORES` + `HMGET`.
  - Older dates, or Redis failure, use the Postgres query on the partial index.
- **Own rank:** `ZREVRANK` + `ZCARD`, or a Postgres count of better rows.
- **Aggregates:** mean and 0–10 histogram of ranked plays come from Postgres, with a 15 s in-process cache.
- **Rebuild:** `rebuildBoard(date)` re-derives the ZSET from Postgres in chunks of 500. It is used by cron (yesterday), moderation (void) and flush recovery.

## 4. Scheduling, cron and lazy fallback

- **`scheduleDay(date)`** (`game/scheduler.ts`) runs in one transaction:
  - If the date already has a puzzle → `exists`.
  - Otherwise it loads all `approved` images and calls `selectDay` (5 + 5, shuffled), inserts `daily_puzzles` (with `onConflictDoNothing`) and 10 `puzzle_items`, and sets those images to `scheduled` with `used_on = date`.
  - Unique constraints on `puzzle_date` and `puzzle_items.image_id` make concurrent schedulers safe. A unique violation retries up to 3 times with a fresh pool.
  - Fewer than 5 approved images of either label → `insufficient_pool`, and no puzzle is created.
- **`ensureScheduled(n, from)`** schedules `from … from+n` and stops at the first insufficient pool.
- **`unscheduleDay(date)`** works only for future dates with no plays. It deletes the puzzle (items cascade) and returns its images to `approved`.
- **Lazy fallback:** `getTodayPuzzle()` (used by `/api/puzzle/today`, `/api/play/current` and `/api/play/start`) calls `scheduleDay(today)` if no puzzle exists. Correctness never depends on the cron. If the pool is empty the API answers `{status:"unavailable", reason:"no_puzzle"}`.
- **Cron:** `vercel.json` schedules `GET /api/cron/daily` at `0 1 * * *`. On Hobby it fires once a day, somewhere within that hour. The handler requires `Authorization: Bearer $CRON_SECRET` (constant-time compare) and fails closed (401) when the secret is unset. `runDailyCron` steps, each idempotent:
  1. `ensureScheduled(SCHEDULE_AHEAD_DAYS (default 7, max 60))` from today. Alerts on an insufficient pool.
  2. Marks today `live` (sets `published_at` once). Archives earlier `scheduled`/`live` puzzles and moves their images to `used`.
  3. Once 00:30 UTC has passed, expires `in_progress` plays for puzzles dated yesterday or earlier.
  4. `rebuildBoard(yesterday)`.
  5. Alerts if the approved pool covers fewer than 10 days.
  6. Upserts `app_meta['cron:last_ok']`.

  Alerts are logged (`[cron] ALERT …`), never emailed.
- **Day-boundary timeline** for puzzle D (all times UTC):

| Time | What happens |
|---|---|
| Before D | Puzzle D usually pre-scheduled by cron (up to `SCHEDULE_AHEAD_DAYS` ahead) or by `images:ingest --days` |
| D 00:00 | `getTodayPuzzle` starts serving D. If D isn't scheduled yet, the first request schedules it lazily. Starts now create plays for D. |
| D 01:00–01:59 | Cron: D marked `live`, D−1 archived, D−1 board rebuilt, D−1 in-progress plays expired (once D 00:30 has passed; otherwise on the next run) |
| D+1 00:00 | D's leaderboard window closes. Finishing D's play after this point sets `late` (not ranked). |
| D+1 00:30 | Grace ends. Guesses for D return 410 and the play becomes `expired`. `GET /api/leaderboard?date=D` reports `final: true` with a long CDN cache. |
| D+1 onward | Credits for D become public. Redis serves D's board for 2 more days, then Postgres. Redis keys expire after 8 days. |

- **Health:** `GET /api/health` → `{ok, db, redis, cron_last_ok}`. It returns 503 when the DB errors.

## 5. API

The full table is in `docs/API.md` (methods, bodies, DTOs, error codes); types are in `src/lib/api-types.ts`. Summary:

| Group | Endpoints |
|---|---|
| Puzzle/play | `GET /api/puzzle/today`, `GET /api/play/current`, `POST /api/play/start`, `POST /api/play/guess`, `GET /api/play/result?date=` |
| Leaderboard | `GET /api/leaderboard?date=&limit=` (public; `s-maxage=15, swr=60` while live, `s-maxage=3600, swr=86400` once final after 00:30 UTC; rejects future dates), `GET /api/leaderboard/me?date=` |
| Account | `GET /api/me`, `DELETE /api/me` (`{confirm:"DELETE"}`), `POST /api/me/claim`, `PATCH /api/me/profile`, `POST /api/me/reset-anon`, `POST /api/me/sign-out`, `GET /api/me/stats` |
| Moderation | `POST /api/report` |
| Auth | `GET/POST /api/auth/[...path]` (restricted proxy), `POST /api/dev-auth/send-otp`, `POST /api/dev-auth/verify` (DEV_AUTH only, else 404) |
| Ops | `GET /api/cron/daily`, `GET /api/health` |
| Dev | `GET /dev-images/img/[file]`: placeholder images from `.local/dev-images` when `IMAGE_CDN_BASE` is unset |

### 5.1 Error codes (from `GameError` and the route handlers)

| Status | Code | When |
|---|---|---|
| 400 | `bad_position`, `bad_guess`, `bad_date`, `no_identity`, `confirm_required`, `invalid_request` | Malformed input |
| 401 | `bad_token` | Token HMAC fails, nonce mismatch, or the token is for a different puzzle |
| 401 | `unauthorized` | Not signed in (claim/profile/delete), or bad cron bearer |
| 401 | `invalid_otp` | Dev auth wrong code |
| 403 | `forbidden` | Token valid but the caller is neither the play's user nor its device |
| 404 | `not_played`, `no_puzzle`, `unknown_image`, `not_found` | Missing play, puzzle or image; disallowed auth path; dev auth disabled |
| 409 | `already_answered`, `out_of_order` | Guess conflicts with the lock |
| 409 | `incomplete` | Result requested before guess 10 |
| 410 | `puzzle_closed` | Guess after 00:30 UTC D+1, or start on an expired play |
| 422 | `invalid_name`, `invalid_report`, `invalid_email` | Validation |
| 429 | `rate_limited` | With `Retry-After` |
| 503 | `unavailable`, `auth_unavailable` | No DB / config error; Neon Auth not configured |
| 500 | `internal` | Anything else (logged, no details returned) |

`GET /api/puzzle/today` and `GET /api/play/current` never error for a missing DB or puzzle. They return `{status:"unavailable", reason}` with 200, so the UI can show "being prepared".

The admin operations exist as service functions in `src/server/admin.ts` (`listReports`, `resolveReport`, `retireImage`, `scheduleOverview`, `adminEnsureScheduled`, `adminUnschedule`), gated by `getAdmin()` (session email in `ADMIN_EMAILS`). They are not exposed as JSON routes; the admin page is **(UI in progress, unverified)**.

## 6. Play lifecycle

1. **Start** (`startPlay`): requires a device id. The route creates the cookie if missing.
   - Finds the identity's play for today. The account's play is preferred over a device play.
   - Otherwise inserts one with a random `token_nonce` (16 bytes) and `share_id` (10 base62) and `last_event_at = now`. It uses `onConflictDoNothing` and re-reads on a lost race (25 parallel starts produce one play, which is tested).
   - Returns `InProgressDTO` (with token), `ResultDTO` if already submitted, or 410 if expired.
2. **Guess** (`submitGuess`), in one transaction:
   - Verify the token HMAC (also done in the route before any DB access).
   - Validate position and guess, and load the puzzle by the token's date.
   - `SELECT … FROM plays WHERE id = $pid FOR UPDATE`.
   - Check that the nonce and puzzle match (else 401) and that the caller owns the play by user or device (else 403).
   - **Replay or past position:** if the stored guess is equal, this is an idempotent replay and returns the same response shape. Otherwise 409 `already_answered`, or `out_of_order` if no guess exists there.
   - **Closed:** if `now ≥ 00:30 UTC D+1` or the play is not in progress, mark the play expired, commit, then return 410 `puzzle_closed`.
   - **Skip ahead:** position > `next_position` → 409 `out_of_order`.
   - Insert the `play_answers` row: `correct` = guess equals label, `ms_taken = now − last_event_at`.
   - **Positions 0–8:** advance `next_position` and `last_event_at`, then return `GuessAcceptedDTO` (position, guess, next position, current + look-ahead image).
   - **Position 9:** in the same transaction, compute the score (voided counts as correct), the duration (sum of `ms_taken`) and the flags (`finalizeFlags`), set `status='submitted'`, `submitted_at` and `leaderboard_eligible`. After commit: `recordPlay` if eligible, then return `ResultDTO`.
3. **Result** (`buildResult`):
   - labels, guesses, correctness, voided flags
   - `pct_correct` per position: `count(correct)/count(*)` over all submitted plays for the puzzle, null for voided items
   - credits (null if retired)
   - rank and total from the board
   - percentile `round((total−rank)/(total−1)·100)`, 100 when alone
   - streak, share text/url, handle
   - `ranked` / `not_ranked_reason`: the first ineligible flag, or `moderated` if the play is ineligible with no flag

Concurrency tests cover parallel conflicting guesses for one position: exactly one is stored and the rest get 409.

## 7. Auth and identity

- **Neon Managed Better Auth** (`auth.ts`): `createNeonAuth({ baseUrl: NEON_AUTH_BASE_URL, cookies: { secret: NEON_AUTH_COOKIE_SECRET } })`, created lazily. The secret must be at least 32 characters in production when Neon Auth is configured; otherwise it throws `ConfigError`.
- **Session reads:** `getSessionUser()` calls Neon **only if the `__Secure-neon-auth.session_token` cookie exists**. Anonymous visitors never trigger a network call. Errors are logged and treated as signed out.
- **Proxy** `/api/auth/[...path]` allows only:
  - `GET get-session`, `GET token`
  - `POST sign-out`, `POST email-otp/send-verification-otp`, `POST sign-in/email-otp`

  Everything else → 404, and Neon unconfigured → 503 `auth_unavailable`. OTP sends are limited by our own `otpIp` and `otpEmail` rules (email hashed with SHA-256). The client uses `@neon/auth/next` `createAuthClient()` (`src/lib/auth-client.ts`).
- **Deletion:** `tryDeleteAuthUser()` calls `deleteUser()`. The managed service currently returns 404, so this yields `false`. `DELETE /api/me` then still deletes app data (`deleteAccountData`: the account's plays, plays of devices it claimed, those `anon_players` rows and the profile; it nulls reporter ids and withdraws board entries), signs out and clears `roai_aid`. The response carries `auth_user_deleted`. An admin removes the Neon Auth user via the console, API or CLI.
- **Dev fake auth:** `DEV_AUTH=true` enables it only when not on Vercel (`VERCEL` unset) and `NEON_AUTH_BASE_URL` is unset.
  - `send-otp` logs code `424242`.
  - `verify` sets an HMAC-signed `roai_dev_session` cookie (30 days) carrying `dev_<sha256(email)[:24]>` as the user id.
- **`authMode()`:** `neon` | `dev` | `unavailable`. It is reported in `GET /api/me`, and the client picks its login flow from it.
- **Device cookie** `roai_aid = <uuid>.<22-char base64url HMAC-SHA256("aid:v1:"+uuid)>` keyed by `ANON_COOKIE_SECRET`. It is httpOnly, `SameSite=Lax`, `Secure` in production, 400 days, and issued only by `POST /api/play/start`. Forged, malformed or non-UUID values are ignored.
- **`getIdentity()`** (`identity.ts`) returns `{user, userId, anonId}`. For signed-in users carrying an unclaimed device cookie, it runs `claimAnon` lazily (failures are logged, not thrown), then `ensureProfile`.
- **Merge** (`merge.ts:claimAnon`) runs in one transaction with the `anon_players` row locked:
  - Skips if the device is claimed by another user.
  - Inserts the profile with the device handle.
  - Moves unowned device plays to the user. On a same-puzzle conflict it appends the `merged_conflict` flag and sets ineligible.
  - Marks the device claimed.
  - After commit: withdraws conflicts from Redis and renames moved board entries. `POST /api/me/claim` returns `{merged_plays, conflicts, skipped}`.

## 8. Anti-cheat and integrity

| Mechanism | Detail |
|---|---|
| Play token | `base64url(JSON{v:1,pid,d,n,iat}).base64url(HMAC-SHA256("pt:"+body))` with `PLAY_TOKEN_SECRET`. `PLAY_TOKEN_SECRET_PREV` is accepted for rotation. Constant-time compare, max 600 chars. The nonce must match `plays.token_nonce`. `iat` is not enforced (no expiry; the grace window bounds usefulness). |
| Ownership | The caller's user id or device id must match the play's (403) |
| Locking | Row lock on the play, plus the `play_answers` PK, plus the `status='in_progress'` guard on finalize |
| Ordering / immutability | Strictly sequential positions. Answered positions can't change. An exact retry is idempotent. |
| One play per day | Partial unique indexes per (puzzle, user) and (puzzle, device), plus the account-wins lookup |
| Timing | Server clock only. `ms_taken` runs from the previous server event, so time away (including a resume) counts. |
| Plausibility flags | `too_fast` (≥ 3 answers < 350 ms, or total < 4 s), `late` (submitted ≥ 00:00 UTC D+1), `merged_conflict`, `moderated`. All are ineligible and always surfaced to the player. |
| Not built | Vercel BotID (could be added behind `BOTID_ENABLED=true`, default off), per-network `multi` flag (IP/UA hashes are stored but unused) |
| Leak tests | Integration test: all 9 in-progress responses plus the resume payloads have the exact key set, contain no forbidden fields, and the only `"real"`/`"ai"` strings in them are the player's own guesses |

## 9. Rate limits (`ratelimit.ts`)

These use an Upstash sliding window (prefix `rl:<name>`, 1.5 s timeout, ephemeral cache) when Redis is configured. Otherwise they fall back to an in-memory sliding window per instance. A missing identifier skips the limit. 429 responses carry `Retry-After`.

| Rule | Limit | Window | Key | Applied in |
|---|---|---|---|---|
| `startIp` | 30 | 60 s | IP hash | `POST /api/play/start` |
| `guessIp` | 600 | 60 s | IP hash | `POST /api/play/guess` |
| `guessPlay` | 40 | 60 s | play id (from token) | `POST /api/play/guess` |
| `otpEmail` | 5 | 1 h | SHA-256(email) | auth proxy OTP send |
| `otpIp` | 10 | 1 h | IP hash | auth proxy OTP send |
| `reportIp` | 10 | 1 h | IP hash | `POST /api/report` |
| `claimUser` | 30 | 60 s | user id | `POST /api/me/claim` |
| `profileUser` | 10 | 60 s | user id | `PATCH /api/me/profile` |

The IP comes from `x-real-ip`, else the first `x-forwarded-for` entry. It is hashed with a per-UTC-day salt (`HMAC(IP_HASH_SECRET, "ipsalt:"+date)`), then SHA-256, truncated to 32 hex characters. Raw IPs are never stored.

## 10. Streaks and stats

- `computeStreaks(dates, today)` (`game/streaks.ts`) works over distinct completed puzzle dates. Consecutive days extend the run. Current = last run if the last date is today or yesterday, else 0. Max = longest run.
- `completedDates` uses the account's submitted plays, or the device's unclaimed plays when anonymous, excluding `merged_conflict`.
- `getStats` (`game/stats.ts`) loads the identity's plays, excludes `merged_conflict`, and computes:
  - played = max(started excluding today's in-progress play, completed)
  - completion %, average, best score + best time at it, perfect days, 0–10 histogram
  - streaks, and the last 60 completed days

  Nothing is stored. Cost is O(plays per identity).
- Per-image % correct is computed at result time (§6) over all submitted plays, ranked or not.

## 11. Share and OG

- `shareText()` (`game/share.ts`) produces three lines: `Real or AI #N S/10[ 🎯] ⏱m:ss`, then a 🟩/🟥 grid (🟦/🟧 high contrast), then `[🔥k ]host/r/<share_id>` (streak shown only when ≥ 2). Unit tests check the canonical format and assert that no label words appear.
- `getSharePublic(shareId)` (`pages.ts`) validates the id (10 base62) and returns the score, the grid (correct or voided), the handle and the puzzle number/date for submitted plays only.
- The `/r/[shareId]` page and its `opengraph-image` (score + grid, no faces, data from the DB) are **(UI in progress, unverified)**.

## 12. Moderation (`admin.ts`, `report.ts`)

- `createReport` validates with zod (22-char public id, reason enum, details ≤ 1000, optional email ≤ 200). It only accepts images in a puzzle dated ≤ today, so future images can't be probed.
- `retireImage` sets `status='retired'`, then:
  - If the image is in a future, unplayed puzzle → `unscheduleDay`.
  - Otherwise `voidItem` sets `puzzle_items.voided` and recomputes `plays.score` with one SQL statement from `play_answers ∪ voided`. It then invalidates the local puzzle cache, clears the aggregate cache and runs `rebuildBoard`.
  - Audited.
- `resolveReport(keep|retire)` resolves that report. A retire resolves all open reports for the image.

## 13. Deployment

**Platform:** Vercel (Hobby is fine pre-monetization), Neon Postgres, Upstash Redis via Marketplace (optional), and Cloudflare R2 public bucket on a custom domain for images. `vercel.json` defines the single daily cron.

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_SITE_URL` | Share links and host (falls back to `VERCEL_PROJECT_PRODUCTION_URL`, then `VERCEL_URL`, then localhost) |
| `LAUNCH_DATE` | Puzzle #1 date |
| `SCHEDULE_AHEAD_DAYS` | Cron schedule-ahead days (default 7) |
| `ADMIN_EMAILS` | Admin allowlist |
| `DATABASE_URL` | Pooled Postgres (request path) |
| `DATABASE_URL_UNPOOLED` | Migrations (optional) |
| `PG_POOL_MAX` | Pool size (default 5) |
| `LOCAL_PGLITE_DIR` | Dev only, ignored on Vercel |
| `NEON_AUTH_BASE_URL` | Neon Auth |
| `NEON_AUTH_COOKIE_SECRET` | Neon Auth |
| `DEV_AUTH` | Dev fake login |
| `PLAY_TOKEN_SECRET`, `PLAY_TOKEN_SECRET_PREV` | Play token HMAC |
| `ANON_COOKIE_SECRET` | Device cookie HMAC |
| `IP_HASH_SECRET` | Daily IP salt |
| `CRON_SECRET` | Cron bearer |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` or `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Redis |
| `IMAGE_CDN_BASE` | R2 custom domain base |
| `LOCAL_DEV_IMAGES_DIR` | Dev placeholder dir |
| `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST` | Optional analytics |
| Scripts only: `CONTENT_DIR`, `FAL_KEY`, `REPLICATE_API_TOKEN`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | Image pipeline (never needed by the app) |

- **Secrets fail closed.** In production (`NODE_ENV=production`), a missing `PLAY_TOKEN_SECRET`, `ANON_COOKIE_SECRET` or `IP_HASH_SECRET` throws `ConfigError`, which maps to 503. The only exception is a local production build that explicitly opts in with `LOCAL_PGLITE_DIR` or `DEV_AUTH` and is not on Vercel. Dev and test derive clearly labelled dev-only secrets.
- **`.env.example`** lists the names only. `.env*` and `.local/` are gitignored.
- **Local:** `pnpm dev:local` runs PGlite in `.local/pglite` with dev auth. `pnpm dev:seed` adds synthetic placeholder images and schedules 7 days.
- **Release:** `pnpm db:migrate` against `DATABASE_URL_UNPOOLED` before promoting.

## 14. Testing

`pnpm test` runs Vitest (node environment, forks pool). Integration tests use an isolated PGlite DB with migrations applied (`tests/helpers/db.ts`) and a fake Redis (`tests/helpers/fake-redis.ts`). No external services are needed.

| Suite | Covers |
|---|---|
| `unit/rules` | `selectDay` always returns 5 + 5 distinct, both labels appear at every position across runs, injected RNG, insufficient pool; shuffle/sample; scoring (voided = correct), duration, `too_fast` thresholds, `late`; dates, puzzle numbers, grace |
| `unit/crypto` | Device cookie and play token round-trip and tamper rejection; id formats (22/10 base62); daily-salted IP hash |
| `unit/encoding` | Composite round-trip, < 2^53, ordering incl. random property check, clamping |
| `unit/streaks` | Consecutive days, gaps, duplicates, month/year boundaries; stats histogram/averages/best/perfect |
| `unit/share` | Canonical format, perfect marker, no streak below 2, high contrast, no label words |
| `unit/handles` | Handle format, display-name validation; in-memory rate limiter |
| `unit/normalize`, `unit/image-pipeline` | 1024×1280 WebP output with no EXIF/ICC/XMP, alpha flatten, EXIF rotation, determinism, label-independent options, < 600 px rejection, focal crop, idempotent state planning; manifest validation, excluded sources, prompt builder (adults only, no names/text), provider selection |
| `integration/migrations` | Migrations apply cleanly |
| `integration/game` | Lazy 5/5 scheduling; current + one look-ahead with allowlisted fields; 25 parallel starts → 1 play; unavailable on a small pool; **no label leak in any of the 9 in-progress responses or resume payloads**, full reveal at the end; 409 for incomplete results; guess locking (idempotent retry, change/skip rejected); parallel conflicting guesses → one stored; bad token/identity/input; close after 00:30 + visible `too_fast`; resume and no replay after logout; server-side per-image timing |
| `integration/services` | Leaderboard Postgres path, Redis parity, own rank, fallback when Redis fails, flushed-board rebuild, top N with anon handles; merge (move, conflict withdrawal, mid-day login, foreign claim, in-progress merge); display names on the board; account deletion; anon reset; multi-day streaks; scheduler no-reuse, pool exhaustion, idempotency/concurrency; cron (schedule ahead, archive, expire, heartbeat); unschedule rules; void on retire with board rebuild; report gating and resolve |

**Not covered:** E2E/browser tests (Playwright is a dev dependency, but there are no suites yet), load tests, the real Neon Auth flow, and R2 upload.

## 15. Known gaps

- **UI:** pages, the admin UI, `/r/[shareId]` and its OG image were in progress at the time of writing (unverified).
- **`moderated` flag:** shown to players but never set by any code path. Voiding recomputes scores instead. An admin "remove play from board" action would set it.
- **Late resume:** after 00:00 UTC, `/api/play/current` and `/api/play/start` reflect the new day's puzzle. An unfinished play from day D can only be finished until 00:30 by a client still holding its token, not after a reload.
- **Puzzle cache:** a 30 s in-process cache per instance. After a void or retire, other instances may serve the old image URL or voided state for up to 30 s. Scores are recomputed in the DB regardless.
- **Unused fields:** `anon_players.last_seen_at` is never updated. IP/UA hashes are stored but not yet used for flags; the daily cron nulls them after 30 days.
- **Token expiry:** the play token has no expiry; the 00:30 grace bounds it.
- **Bot defence:** no BotID, no per-network flag. Integrity relies on DB constraints, rate limits and `too_fast`.
- **Deletion side effects:** hard-deleting plays on account deletion shifts historical % correct and ranks slightly.
- **Auth identity deletion:** manual admin step (Neon managed service limitation).
- **Cron alerts:** log-only. External uptime/alerting on `/api/health` and `cron_last_ok` is recommended but not configured.
- **Scheduling quality:** no difficulty curve or source spreading. Selection is uniform within each label.
