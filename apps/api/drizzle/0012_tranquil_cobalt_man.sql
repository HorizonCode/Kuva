ALTER TABLE "api_keys" ADD COLUMN "scopes" jsonb DEFAULT '["read","upload","delete"]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "uploads_user_deleted_idx" ON "uploads" USING btree ("user_id","deleted_at");