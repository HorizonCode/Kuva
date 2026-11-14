ALTER TABLE "folders" ADD COLUMN "favorite" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "favorite" boolean DEFAULT false NOT NULL;