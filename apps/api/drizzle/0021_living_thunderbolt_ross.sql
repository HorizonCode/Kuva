ALTER TYPE "public"."upload_status" ADD VALUE 'quarantined';--> statement-breakpoint
CREATE TABLE "upload_visitors" (
	"id" uuid PRIMARY KEY NOT NULL,
	"upload_id" uuid NOT NULL,
	"visitor_hash" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "analytics_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "last_accessed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "last_referrer" varchar(255);--> statement-breakpoint
ALTER TABLE "upload_visitors" ADD CONSTRAINT "upload_visitors_upload_id_uploads_id_fk" FOREIGN KEY ("upload_id") REFERENCES "public"."uploads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "upload_visitors_upload_visitor_idx" ON "upload_visitors" USING btree ("upload_id","visitor_hash");--> statement-breakpoint
CREATE INDEX "upload_visitors_upload_idx" ON "upload_visitors" USING btree ("upload_id");