CREATE TABLE "instance_pages" (
	"id" varchar(32) PRIMARY KEY DEFAULT 'home' NOT NULL,
	"source" text NOT NULL,
	"html" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
