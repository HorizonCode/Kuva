ALTER TABLE "uploads" ADD COLUMN "password_hash" text;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "password_salt" text;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "protected_payload" text;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "delete_on_read" boolean DEFAULT false NOT NULL;