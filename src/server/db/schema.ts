import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const imageLabel = pgEnum("image_label", ["real", "ai"]);
export const imageStatus = pgEnum("image_status", [
  "approved",
  "scheduled",
  "used",
  "retired",
]);
export const puzzleStatus = pgEnum("puzzle_status", ["scheduled", "live", "archived"]);
export const playStatus = pgEnum("play_status", ["in_progress", "submitted", "expired"]);
export const reportStatus = pgEnum("report_status", ["open", "resolved_removed", "resolved_kept"]);

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const day = (name: string) => date(name, { mode: "string" });

// ---------------------------------------------------------------------------
// Profiles: app-owned, keyed by the Neon Auth user id (no FK into neon_auth)
// ---------------------------------------------------------------------------
export const profiles = pgTable("profiles", {
  userId: text("user_id").primaryKey(),
  handle: text("handle").notNull(),
  displayName: text("display_name"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// App tables
// ---------------------------------------------------------------------------
export const anonPlayers = pgTable(
  "anon_players",
  {
    id: uuid("id").primaryKey(),
    handle: text("handle").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    claimedByUserId: text("claimed_by_user_id"),
    claimedAt: ts("claimed_at"),
  },
  (t) => [index("anon_players_claimed_idx").on(t.claimedByUserId)],
);

export const images = pgTable(
  "images",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    publicId: text("public_id").notNull().unique(),
    label: imageLabel("label").notNull(),
    source: text("source").notNull(),
    sourceUrl: text("source_url"),
    license: text("license").notNull(),
    authorName: text("author_name"),
    authorUrl: text("author_url"),
    generatorModel: text("generator_model"),
    prompt: text("prompt"),
    tags: jsonb("tags").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    sha256: text("sha256").notNull().unique(),
    status: imageStatus("status").notNull().default("approved"),
    createdAt: ts("created_at").notNull().defaultNow(),
    usedOn: day("used_on"),
  },
  (t) => [
    index("images_status_label_idx").on(t.status, t.label),
    check("images_public_id_fmt", sql`${t.publicId} ~ '^[0-9A-Za-z]{22}$'`),
    check("images_ai_has_model", sql`${t.label} = 'real' OR ${t.generatorModel} IS NOT NULL`),
  ],
);

export const dailyPuzzles = pgTable("daily_puzzles", {
  id: uuid("id").primaryKey().defaultRandom(),
  puzzleDate: day("puzzle_date").notNull().unique(),
  puzzleNumber: integer("puzzle_number").notNull(),
  status: puzzleStatus("status").notNull().default("scheduled"),
  createdAt: ts("created_at").notNull().defaultNow(),
  publishedAt: ts("published_at"),
});

export const puzzleItems = pgTable(
  "puzzle_items",
  {
    puzzleId: uuid("puzzle_id")
      .notNull()
      .references(() => dailyPuzzles.id, { onDelete: "cascade" }),
    position: smallint("position").notNull(),
    imageId: uuid("image_id")
      .notNull()
      .references(() => images.id),
    voided: boolean("voided").notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.puzzleId, t.position] }),
    uniqueIndex("puzzle_items_image_uidx").on(t.imageId),
    check("puzzle_items_pos_range", sql`${t.position} >= 0 AND ${t.position} < 50`),
  ],
);

export const plays = pgTable(
  "plays",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    puzzleId: uuid("puzzle_id")
      .notNull()
      .references(() => dailyPuzzles.id),
    userId: text("user_id"),
    anonId: uuid("anon_id").references(() => anonPlayers.id, { onDelete: "set null" }),
    status: playStatus("status").notNull().default("in_progress"),
    nextPosition: smallint("next_position").notNull().default(0),
    startedAt: ts("started_at").notNull().defaultNow(),
    lastEventAt: ts("last_event_at").notNull().defaultNow(),
    submittedAt: ts("submitted_at"),
    durationMs: integer("duration_ms"),
    score: smallint("score"),
    tokenNonce: text("token_nonce").notNull().unique(),
    shareId: text("share_id").notNull().unique(),
    leaderboardEligible: boolean("leaderboard_eligible").notNull().default(true),
    flags: text("flags").array().notNull().default(sql`'{}'::text[]`),
    ipHash: text("ip_hash"),
    uaHash: text("ua_hash"),
  },
  (t) => [
    uniqueIndex("plays_one_per_user")
      .on(t.puzzleId, t.userId)
      .where(sql`${t.userId} is not null`),
    uniqueIndex("plays_one_per_anon")
      .on(t.puzzleId, t.anonId)
      .where(sql`${t.anonId} is not null`),
    index("plays_leaderboard_idx")
      .on(t.puzzleId, t.score.desc(), t.durationMs.asc(), t.submittedAt.asc())
      .where(sql`${t.status} = 'submitted' and ${t.leaderboardEligible}`),
    index("plays_user_idx").on(t.userId),
    index("plays_anon_idx").on(t.anonId),
    index("plays_puzzle_status_idx").on(t.puzzleId, t.status),
    check(
      "plays_submitted_complete",
      sql`${t.status} <> 'submitted' OR (${t.submittedAt} IS NOT NULL AND ${t.score} IS NOT NULL AND ${t.durationMs} IS NOT NULL)`,
    ),
  ],
);

export const playAnswers = pgTable(
  "play_answers",
  {
    playId: uuid("play_id")
      .notNull()
      .references(() => plays.id, { onDelete: "cascade" }),
    position: smallint("position").notNull(),
    guess: imageLabel("guess").notNull(),
    correct: boolean("correct").notNull(),
    answeredAt: ts("answered_at").notNull().defaultNow(),
    msTaken: integer("ms_taken").notNull(),
  },
  (t) => [primaryKey({ columns: [t.playId, t.position] })],
);

export const imageReports = pgTable(
  "image_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Null for takedown requests that describe an image without its id.
    imageId: uuid("image_id").references(() => images.id, { onDelete: "cascade" }),
    reason: text("reason").notNull(),
    details: text("details"),
    contactEmail: text("contact_email"),
    reporterUserId: text("reporter_user_id"),
    reporterAnonId: uuid("reporter_anon_id"),
    status: reportStatus("status").notNull().default("open"),
    createdAt: ts("created_at").notNull().defaultNow(),
    resolvedAt: ts("resolved_at"),
    resolvedBy: text("resolved_by"),
  },
  (t) => [
    index("image_reports_status_idx").on(t.status, t.createdAt),
    check(
      "image_reports_reason",
      sql`${t.reason} IN ('self','copyright','offensive','wrong_label','other')`,
    ),
  ],
);

export const auditLog = pgTable("audit_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  actor: text("actor").notNull(),
  action: text("action").notNull(),
  target: text("target").notNull(),
  details: jsonb("details").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const appMeta = pgTable("app_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});
