CREATE TABLE "upload_deletion_tombstones" (
	"upload_id" uuid PRIMARY KEY NOT NULL,
	"short_id" varchar(12) NOT NULL,
	"owner_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"replayed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "upload_deletion_tombstones_expires_at_idx" ON "upload_deletion_tombstones" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "upload_deletion_tombstones_pending_idx" ON "upload_deletion_tombstones" USING btree ("replayed_at","created_at");