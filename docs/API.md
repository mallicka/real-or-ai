# Real or AI: HTTP API contract

All JSON. Types live in `src/lib/api-types.ts` (import them on the client). Errors: `{ "error": "<code>", "message"?: "…" }` with the HTTP status below. Every player-specific response is `Cache-Control: private, no-store`.

Identity is (a) the Neon Auth session (if signed in) and (b) the signed httpOnly device cookie `roai_aid`, issued on the first `POST /api/play/start`.

| Method | Path | Body / query | 200 response | Errors |
|---|---|---|---|---|
| GET | `/api/puzzle/today` | – | `PuzzleStatusDTO` (`status: "available" \| "unavailable"`; always 200) | – |
| GET | `/api/play/current` | – | `CurrentPlayDTO`: `none` (with puzzle info), `unavailable`, `InProgressDTO` (resume) or `ResultDTO` (already finished). Never creates a cookie. | – |
| POST | `/api/play/start` | `{}` | `InProgressDTO` (new or resumed) or `ResultDTO` (already done) or `{status:"unavailable"}` | 410 `puzzle_closed`, 429 |
| POST | `/api/play/guess` | `{ token, position, guess: "real"\|"ai" }` | positions 0–8: `GuessAcceptedDTO` `{status:"in_progress", position, guess, next_position, items}`; position 9: `ResultDTO` (`status:"complete"`). An exact retry (same position and guess) never records another answer, but returns the play's *current* state: after the player has moved on it reports the latest `next_position`/`items`, and once the play is complete any retry returns `ResultDTO`. Pick the DTO by `status`, not by the submitted position. | 400 `bad_*`, 401 `bad_token`, 403 `forbidden`, 409 `already_answered` / `out_of_order`, 410 `puzzle_closed`, 429 |
| GET | `/api/play/result?date=YYYY-MM-DD` | date optional (today) | `ResultDTO` | 404 `not_played`, 409 `incomplete` |
| GET | `/api/leaderboard?date=YYYY-MM-DD&limit=100` | date optional (today) | `LeaderboardDTO` (public, `s-maxage=15`) | 400 |
| GET | `/api/leaderboard/me?date=` | – | `MyRankDTO` | – |
| GET | `/api/me` | – | `MeDTO` (auth mode, user handle/display name, is_admin; runs lazy merge) | – |
| POST | `/api/me/claim` | `{}` | `ClaimDTO` | 401 |
| PATCH | `/api/me/profile` | `{ display_name: string \| null }` | `{ display_name }` | 401, 422 `{error:"invalid_name", message}` |
| DELETE | `/api/me` | `{ confirm: "DELETE" }` | `{ ok: true, auth_user_deleted: boolean }` and signs out | 400, 401 |
| POST | `/api/me/reset-anon` | `{}` | `{ ok: true }` (deletes this device's anonymous data, clears cookie) | – |
| POST | `/api/me/sign-out` | `{}` | `{ ok: true }` | – |
| GET | `/api/me/stats` | – | `StatsDTO` | – |
| POST | `/api/report` | `{ public_id, reason: "self"\|"copyright"\|"offensive"\|"wrong_label"\|"other", details?, contact_email? }` | `{ ok: true, id }` | 404 `unknown_image`, 422, 429 |
| * | `/api/auth/[...path]` | Neon Auth proxy (OTP send / sign-in / session / sign-out only) | – | 404, 429, 503 `auth_unavailable` |
| POST | `/api/dev-auth/send-otp`, `/api/dev-auth/verify` | `{email}`, `{email, otp}` (DEV_AUTH only; code is logged) | `{ ok: true }` | 404 when disabled |
| GET | `/api/cron/daily` | `Authorization: Bearer $CRON_SECRET` | `CronReport` | 401 |
| GET | `/api/health` | – | `{ ok, db, redis, cron_last_ok }` | – |

## Label hiding rules

- Before the 10th guess, payloads contain only: position, the player's own guesses, and image `public_id/url/width/height`. No label, correctness, score, % correct, credit, source or generator. Tests assert this for all 9 in-progress responses and the resume payload.
- At most the current image plus one look-ahead is delivered.
- `ResultDTO` (labels, % correct, credits) is only produced for submitted plays.
- Pages never embed puzzle data in HTML/RSC; the game island fetches these no-store APIs.
