CREATE TYPE "public"."image_label" AS ENUM('real', 'ai');--> statement-breakpoint
CREATE TYPE "public"."image_status" AS ENUM('approved', 'scheduled', 'used', 'retired');--> statement-breakpoint
CREATE TYPE "public"."play_status" AS ENUM('in_progress', 'submitted', 'expired');--> statement-breakpoint
CREATE TYPE "public"."puzzle_status" AS ENUM('scheduled', 'live', 'archived');--> statement-breakpoint
CREATE TYPE "public"."report_status" AS ENUM('open', 'resolved_removed', 'resolved_kept');--> statement-breakpoint
CREATE TABLE "anon_players" (
	"id" uuid PRIMARY KEY NOT NULL,
	"handle" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_by_user_id" text,
	"claimed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "app_meta" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"target" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "daily_puzzles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"puzzle_date" date NOT NULL,
	"puzzle_number" integer NOT NULL,
	"status" "puzzle_status" DEFAULT 'scheduled' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "daily_puzzles_puzzle_date_unique" UNIQUE("puzzle_date")
);
--> statement-breakpoint
CREATE TABLE "image_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"image_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"details" text,
	"contact_email" text,
	"reporter_user_id" text,
	"reporter_anon_id" uuid,
	"status" "report_status" DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" text,
	CONSTRAINT "image_reports_reason" CHECK ("image_reports"."reason" IN ('self','copyright','offensive','wrong_label','other'))
);
--> statement-breakpoint
CREATE TABLE "images" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"public_id" text NOT NULL,
	"label" "image_label" NOT NULL,
	"source" text NOT NULL,
	"source_url" text,
	"license" text NOT NULL,
	"author_name" text,
	"author_url" text,
	"generator_model" text,
	"prompt" text,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"sha256" text NOT NULL,
	"status" "image_status" DEFAULT 'approved' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"used_on" date,
	CONSTRAINT "images_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "images_sha256_unique" UNIQUE("sha256"),
	CONSTRAINT "images_public_id_fmt" CHECK ("images"."public_id" ~ '^[0-9A-Za-z]{22}$'),
	CONSTRAINT "images_ai_has_model" CHECK ("images"."label" = 'real' OR "images"."generator_model" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "play_answers" (
	"play_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"guess" "image_label" NOT NULL,
	"correct" boolean NOT NULL,
	"answered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ms_taken" integer NOT NULL,
	CONSTRAINT "play_answers_play_id_position_pk" PRIMARY KEY("play_id","position")
);
--> statement-breakpoint
CREATE TABLE "plays" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"puzzle_id" uuid NOT NULL,
	"user_id" text,
	"anon_id" uuid,
	"status" "play_status" DEFAULT 'in_progress' NOT NULL,
	"next_position" smallint DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_event_at" timestamp with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp with time zone,
	"duration_ms" integer,
	"score" smallint,
	"token_nonce" text NOT NULL,
	"share_id" text NOT NULL,
	"leaderboard_eligible" boolean DEFAULT true NOT NULL,
	"flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"ip_hash" text,
	"ua_hash" text,
	CONSTRAINT "plays_token_nonce_unique" UNIQUE("token_nonce"),
	CONSTRAINT "plays_share_id_unique" UNIQUE("share_id"),
	CONSTRAINT "plays_submitted_complete" CHECK ("plays"."status" <> 'submitted' OR ("plays"."submitted_at" IS NOT NULL AND "plays"."score" IS NOT NULL AND "plays"."duration_ms" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "profiles" (
	"user_id" text PRIMARY KEY NOT NULL,
	"handle" text NOT NULL,
	"display_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "puzzle_items" (
	"puzzle_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"image_id" uuid NOT NULL,
	"voided" boolean DEFAULT false NOT NULL,
	CONSTRAINT "puzzle_items_puzzle_id_position_pk" PRIMARY KEY("puzzle_id","position"),
	CONSTRAINT "puzzle_items_pos_range" CHECK ("puzzle_items"."position" >= 0 AND "puzzle_items"."position" < 50)
);
--> statement-breakpoint
ALTER TABLE "image_reports" ADD CONSTRAINT "image_reports_image_id_images_id_fk" FOREIGN KEY ("image_id") REFERENCES "public"."images"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "play_answers" ADD CONSTRAINT "play_answers_play_id_plays_id_fk" FOREIGN KEY ("play_id") REFERENCES "public"."plays"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plays" ADD CONSTRAINT "plays_puzzle_id_daily_puzzles_id_fk" FOREIGN KEY ("puzzle_id") REFERENCES "public"."daily_puzzles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plays" ADD CONSTRAINT "plays_anon_id_anon_players_id_fk" FOREIGN KEY ("anon_id") REFERENCES "public"."anon_players"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puzzle_items" ADD CONSTRAINT "puzzle_items_puzzle_id_daily_puzzles_id_fk" FOREIGN KEY ("puzzle_id") REFERENCES "public"."daily_puzzles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "puzzle_items" ADD CONSTRAINT "puzzle_items_image_id_images_id_fk" FOREIGN KEY ("image_id") REFERENCES "public"."images"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "anon_players_claimed_idx" ON "anon_players" USING btree ("claimed_by_user_id");--> statement-breakpoint
CREATE INDEX "image_reports_status_idx" ON "image_reports" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "images_status_label_idx" ON "images" USING btree ("status","label");--> statement-breakpoint
CREATE UNIQUE INDEX "plays_one_per_user" ON "plays" USING btree ("puzzle_id","user_id") WHERE "plays"."user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "plays_one_per_anon" ON "plays" USING btree ("puzzle_id","anon_id") WHERE "plays"."anon_id" is not null;--> statement-breakpoint
CREATE INDEX "plays_leaderboard_idx" ON "plays" USING btree ("puzzle_id","score" DESC NULLS LAST,"duration_ms","submitted_at") WHERE "plays"."status" = 'submitted' and "plays"."leaderboard_eligible";--> statement-breakpoint
CREATE INDEX "plays_user_idx" ON "plays" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "plays_anon_idx" ON "plays" USING btree ("anon_id");--> statement-breakpoint
CREATE INDEX "plays_puzzle_status_idx" ON "plays" USING btree ("puzzle_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "puzzle_items_image_uidx" ON "puzzle_items" USING btree ("image_id");