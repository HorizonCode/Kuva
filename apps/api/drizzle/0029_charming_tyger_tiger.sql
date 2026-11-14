CREATE TABLE "upload_file_deletions" (
	"upload_id" uuid PRIMARY KEY NOT NULL,
	"short_id" varchar(12) NOT NULL,
	"extension" varchar(16) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text
);
--> statement-breakpoint
DROP INDEX "upload_deletion_tombstones_pending_idx";--> statement-breakpoint
ALTER TABLE "upload_deletion_tombstones" ADD COLUMN "claimed_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "upload_deletion_tombstones" ADD COLUMN "claim_id" varchar(128);--> statement-breakpoint
CREATE INDEX "upload_file_deletions_next_attempt_idx" ON "upload_file_deletions" USING btree ("next_attempt_at");--> statement-breakpoint
CREATE INDEX "upload_deletion_tombstones_pending_idx" ON "upload_deletion_tombstones" USING btree ("replayed_at","claimed_until","created_at");