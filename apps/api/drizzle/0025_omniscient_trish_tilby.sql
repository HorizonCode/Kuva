ALTER TABLE "uploads" ADD COLUMN "status_reason" text;--> statement-breakpoint
CREATE INDEX "audit_events_target_idx" ON "audit_events" USING btree ("target_id");--> statement-breakpoint
CREATE INDEX "uploads_status_updated_idx" ON "uploads" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "uploads_status_created_idx" ON "uploads" USING btree ("status","created_at");