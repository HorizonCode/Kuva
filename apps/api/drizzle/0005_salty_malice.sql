CREATE TABLE "instance_settings" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"name" varchar(64) DEFAULT 'Kuva' NOT NULL,
	"headline" varchar(80) DEFAULT 'Upload anything.' NOT NULL,
	"headline_accent" varchar(80) DEFAULT 'Share one link.' NOT NULL,
	"description" text DEFAULT 'Images, files, text and short links, hosted on this instance — no third-party services in the loop. Upload from the browser, ShareX, or XerahS and share the link anywhere.' NOT NULL,
	"footer_text" varchar(160) DEFAULT 'Self-hosted · No third-party services · No trackers' NOT NULL,
	"accent_color" varchar(7) DEFAULT '#c9b8ff' NOT NULL,
	"background_color" varchar(7) DEFAULT '#0f0f11' NOT NULL,
	"surface_color" varchar(7) DEFAULT '#1c1c21' NOT NULL,
	"text_color" varchar(7) DEFAULT '#f5f5f7' NOT NULL,
	"font" varchar(24) DEFAULT 'unbounded' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
