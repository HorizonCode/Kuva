ALTER TABLE "instance_settings" ADD COLUMN "mono_font" varchar(24) DEFAULT 'mono' NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "custom_mono_font" jsonb;