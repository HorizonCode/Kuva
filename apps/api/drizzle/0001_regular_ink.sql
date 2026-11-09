CREATE TYPE "public"."upload_kind" AS ENUM('image', 'file', 'text', 'link');--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "kind" "upload_kind" DEFAULT 'image' NOT NULL;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "text_content" text;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "target_url" text;--> statement-breakpoint
CREATE INDEX "uploads_kind_idx" ON "uploads" USING btree ("kind");