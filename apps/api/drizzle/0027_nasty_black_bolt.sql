ALTER TABLE "uploads" ADD COLUMN "retained_until" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "uploads_retained_until_idx" ON "uploads" USING btree ("retained_until");