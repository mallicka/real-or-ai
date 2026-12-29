# Real or AI MVP: Implementation Plan

**Goal:** Ship a working, tested daily "Real or AI" guessing game: 10 portraits a day (exactly 5 real and 5 AI), answers revealed only at the end, with a global leaderboard, OTP login, streaks, sharing and moderation.

**Architecture:** Next.js 16.5 App Router (Cache Components on) with a static shell and client game island that talks to JSON route handlers. A server-only service layer (`src/server/**`) owns all game rules and is exercised directly by integration tests against PGlite. Postgres (Drizzle) is the source of truth. Upstash Redis is optional: it holds the live leaderboard ZSET and rate limits, falling back to Postgres or an in-memory limiter.

**Tech stack:** Next 16.5.3, React 19.3, Drizzle 0.45 + drizzle-kit 0.31 (node-postgres `pg` Pool; PGlite for tests and local dev), Neon Managed Better Auth (`@neon/auth`, email OTP; no email code in the app), @upstash/redis + @upstash/ratelimit, zod 4, sharp, Vitest 5.

**Auth change (owner):** Resend, `better-auth` and the drizzle adapter were dropped. An app-owned `profiles` table is keyed by the Neon Auth user id (text, no FK). `/api/auth/[...path]` proxies only OTP send / sign-in / session / token / sign-out, with our own OTP rate limits. Merge runs via `/api/me/claim` after sign-in and lazily in `getIdentity()`. Neon is never called without its session cookie. `DEV_AUTH=true` gives a fake login for local use (fixed code, disabled on Vercel).

**Specs:** `docs/PRD.md`, `docs/SPEC.md`, `docs/IMAGE-SOURCING.md`. Owner overrides win wherever they conflict with the specs.

## Global constraints (owner overrides)
- Exactly 5 real + 5 AI per day, CSPRNG-shuffled, same order for everyone.
- No label, correctness, score, pct_correct, attribution, source or generator in any payload before the 10th guess. In-progress DTOs are `{position, guess}` and `{position, public_id, url, width, height}` only.
- Guesses are locked server-side, in order, immutable, idempotent on exact retry, and race-safe (row lock + PK).
- The 10th guess finalizes atomically and returns the result. `/api/play/result` refuses incomplete plays (409).
- One global daily board including anonymous players. Order: score desc, duration asc, submitted asc. Top 100 + own rank.
- BotID is not included (it would sit behind `BOTID_ENABLED`; see gaps). `too_fast` uses the spec thresholds (≥3 images under 350 ms, or total under 4 s) and is shown to the player, never applied silently.
- Build, lint, typecheck and unit tests pass with no env vars set. db, auth and redis initialize lazily.
- Secrets fail closed in production. Dev uses derived dev secrets.
- No secrets, manifests or seeds are committed.

## File map
- `src/server/db/{schema,index}.ts`: Drizzle schema plus a lazy `getDb()` (pg Pool or PGlite).
- `src/server/env.ts`: env access, site URL, secrets (fail closed in production).
- `src/server/crypto.ts`: HMAC anon cookie, play token, ids, IP hash.
- `src/server/game/{rules,scheduler,puzzle,play,stats,streaks,share,handles}.ts`: core rules (DTO building lives in `play.ts`).
- `src/server/leaderboard/{encoding,store}.ts`: Redis ZSET encoding plus a Postgres fallback.
- `src/server/identity.ts`, `src/server/merge.ts`, `src/server/auth.ts`: identity, anon merge, Neon Auth (lazy) + dev fake auth.
- `src/lib/api-types.ts` (allowlisted DTOs), `src/lib/auth-client.ts` (client OTP facade), `docs/API.md` (contract).
- `src/server/{redis,ratelimit,report,admin,cron,account}.ts`
- `src/app/api/**`: thin route handlers over the service layer.
- `src/app/**`: pages (home/game, leaderboard, stats, login, settings, r/[shareId], credits, about, privacy, terms, report, admin).
- `scripts/**`: image pipeline (generate, normalize, upload, ingest), db:migrate, dev:seed.
- `tests/unit/**`, `tests/integration/**` (PGlite).

## Tasks (each ends green, then committed)
1. Tooling: vitest, tsx, scripts, CI workflow, env example.
2. Schema + migrations + `getDb` + PGlite test harness.
3. Pure rules with unit tests first: tokens/cookies, selection/shuffle, scoring/flags, encoding, streaks, share text, handles, names.
4. Service layer with integration tests: scheduler, start/guess/finalize, leak tests, concurrency, result, leaderboard (PG + fake Redis), merge, stats, cron, deletion, reports.
5. Route handlers + auth (lazy Neon Auth, restricted proxy, dev fake auth, graceful unavailability).
6. UI: game island, results/reveal, share, leaderboard, stats, login, settings, share page + OG, static pages, admin.
7. Image pipeline scripts + normalization tests. Dev seed with synthetic placeholders.
8. Docs (PRD/SPEC/IMAGE-SOURCING updated, README, .env.example), browser check at 390x844, final verification.

## Review focus
- Label leakage via RSC/HTML: the game state is fetched client-side from no-store APIs. Pages never embed puzzle data.
- Cache Components: every DB/cookie read sits behind `connection()` or Suspense, so builds work without env vars.
- Merge correctness when the same puzzle was played on two identities.
- Day-boundary grace (00:30 UTC) and leaderboard eligibility after midnight.
- Redis down or misconfigured: leaderboard and rate limits must degrade instead of throwing.

## Execution
Backend (service layer, routes, tests) is built first and the API contract is frozen in `docs/API.md`. The UI, image pipeline and as-built docs then proceed in parallel against that contract. Final gate: lint, typecheck, test and build all green with no env vars, plus a browser check at 390x844.
